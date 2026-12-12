//! What extensions keep secret, such as the tokens of accounts (SRS EXT-6).
//!
//! The secrets are in `<data>/secrets.json`, encrypted with a key that is in
//! the system's keychain: there is one entry there, however many secrets
//! there are, and none of the limits on size that some keychains have.
//! Without the keychain nothing is kept: a secret is never written in the
//! clear.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::error::{Error, Result};
use super::fs::{atomic_write, blocking};
use super::paths::AppPaths;

const CHANGED_EVENT: &str = "secrets-changed";
const KEY_LEN: usize = 32;

type Key = [u8; KEY_LEN];

/// By extension, then by the extension's own name for it.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Kept {
    #[serde(default)]
    secrets: BTreeMap<String, BTreeMap<String, String>>,
}

/// Where the key is. The tests have one of their own.
trait KeyStore {
    fn read(&self) -> Result<Option<Vec<u8>>>;
    fn write(&self, key: &[u8]) -> Result<()>;
}

struct Keychain {
    service: String,
}

impl Keychain {
    fn entry(&self) -> Result<keyring::Entry> {
        keyring::Entry::new(&self.service, "extension secrets").map_err(refused)
    }
}

fn refused(error: keyring::Error) -> Error {
    Error::new(
        "EACCES",
        format!("The system keychain cannot be used: {error}"),
    )
}

impl KeyStore for Keychain {
    fn read(&self) -> Result<Option<Vec<u8>>> {
        match self.entry()?.get_secret() {
            Ok(key) => Ok(Some(key)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(refused(error)),
        }
    }

    fn write(&self, key: &[u8]) -> Result<()> {
        self.entry()?.set_secret(key).map_err(refused)
    }
}

struct Vault<'a> {
    file: PathBuf,
    store: &'a dyn KeyStore,
    /// Asked for once: the system may ask the user each time.
    key: &'a mut Option<Key>,
}

impl Vault<'_> {
    fn kept(&self) -> Result<Kept> {
        match std::fs::read(&self.file) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| {
                Error::new(
                    "EINVAL",
                    format!("cannot read {}: {e}", self.file.display()),
                )
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Kept::default()),
            Err(e) => Err(e.into()),
        }
    }

    fn write(&self, kept: &Kept) -> Result<()> {
        let text =
            serde_json::to_vec_pretty(kept).map_err(|e| Error::new("EINVAL", e.to_string()))?;
        atomic_write(&self.file, &text)
    }

    /// The key, if there is one yet.
    fn key(&mut self) -> Result<Option<Key>> {
        if self.key.is_none() {
            *self.key = self
                .store
                .read()?
                .and_then(|bytes| Key::try_from(bytes.as_slice()).ok());
        }
        Ok(*self.key)
    }

    fn key_or_new(&mut self) -> Result<Key> {
        if let Some(key) = self.key()? {
            return Ok(key);
        }
        let mut key = [0; KEY_LEN];
        random(&mut key)?;
        self.store.write(&key)?;
        *self.key = Some(key);
        Ok(key)
    }

    /// One that cannot be decrypted is as good as none: its key is gone.
    fn get(&mut self, extension: &str, name: &str) -> Result<Option<String>> {
        let kept = self.kept()?;
        let Some(secret) = kept.secrets.get(extension).and_then(|own| own.get(name)) else {
            return Ok(None);
        };
        let Some(key) = self.key()? else {
            return Ok(None);
        };
        Ok(decrypt(&key, extension, name, secret))
    }

    fn set(&mut self, extension: &str, name: &str, value: &str) -> Result<()> {
        let key = self.key_or_new()?;
        let mut kept = self.kept()?;
        kept.secrets
            .entry(extension.to_owned())
            .or_default()
            .insert(name.to_owned(), encrypt(&key, extension, name, value)?);
        self.write(&kept)
    }

    /// Whether there was one.
    fn remove(&mut self, extension: &str, name: &str) -> Result<bool> {
        let mut kept = self.kept()?;
        let Some(own) = kept.secrets.get_mut(extension) else {
            return Ok(false);
        };
        if own.remove(name).is_none() {
            return Ok(false);
        }
        if own.is_empty() {
            kept.secrets.remove(extension);
        }
        self.write(&kept)?;
        Ok(true)
    }

    fn names(&self, extension: &str) -> Result<Vec<String>> {
        let kept = self.kept()?;
        Ok(kept
            .secrets
            .get(extension)
            .map(|own| own.keys().cloned().collect())
            .unwrap_or_default())
    }
}

fn random(bytes: &mut [u8]) -> Result<()> {
    SystemRandom::new()
        .fill(bytes)
        .map_err(|_| Error::new("EIO", "the system gives no random numbers"))
}

fn cipher(key: &Key) -> Result<LessSafeKey> {
    UnboundKey::new(&AES_256_GCM, key)
        .map(LessSafeKey::new)
        .map_err(|_| Error::new("EINVAL", "the key for secrets is not valid"))
}

/// Whose secret it is belongs to it: moved to another extension, it cannot
/// be read.
fn owner(extension: &str, name: &str) -> Aad<Vec<u8>> {
    Aad::from(format!("{}:{extension}{name}", extension.len()).into_bytes())
}

/// A random number first, then the text.
fn encrypt(key: &Key, extension: &str, name: &str, value: &str) -> Result<String> {
    let mut nonce = [0; NONCE_LEN];
    random(&mut nonce)?;
    let mut bytes = value.as_bytes().to_vec();
    cipher(key)?
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce),
            owner(extension, name),
            &mut bytes,
        )
        .map_err(|_| Error::new("EIO", "the secret could not be encrypted"))?;
    Ok(BASE64.encode([&nonce[..], &bytes].concat()))
}

fn decrypt(key: &Key, extension: &str, name: &str, secret: &str) -> Option<String> {
    let mut bytes = BASE64.decode(secret).ok()?;
    if bytes.len() < NONCE_LEN {
        return None;
    }
    let mut text = bytes.split_off(NONCE_LEN);
    let nonce = Nonce::try_assume_unique_for_key(&bytes).ok()?;
    let text = cipher(key)
        .ok()?
        .open_in_place(nonce, owner(extension, name), &mut text)
        .ok()?;
    String::from_utf8(text.to_vec()).ok()
}

/// The key, once it has been asked for. Held while the file is read and written.
#[derive(Default)]
pub struct Secrets(Mutex<Option<Key>>);

async fn with_vault<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    work: impl FnOnce(&mut Vault) -> Result<T> + Send + 'static,
) -> Result<T> {
    blocking(move || {
        let store = Keychain {
            service: app.config().identifier.clone(),
        };
        let secrets = app.state::<Secrets>();
        let mut key = secrets.0.lock().unwrap_or_else(|e| e.into_inner());
        work(&mut Vault {
            file: file(&app.state::<AppPaths>().data_dir),
            store: &store,
            key: &mut key,
        })
    })
    .await
}

fn file(data_dir: &Path) -> PathBuf {
    data_dir.join("secrets.json")
}

#[derive(Clone, Serialize)]
struct Changed {
    extension: String,
    key: String,
}

#[tauri::command]
pub async fn secret_get<R: Runtime>(
    app: AppHandle<R>,
    extension: String,
    key: String,
) -> Result<Option<String>> {
    with_vault(app, move |vault| vault.get(&extension, &key)).await
}

/// Keeps a secret, or without a value forgets it, and tells every window.
#[tauri::command]
pub async fn secret_set<R: Runtime>(
    app: AppHandle<R>,
    extension: String,
    key: String,
    value: Option<String>,
) -> Result<()> {
    let changed = Changed {
        extension: extension.clone(),
        key: key.clone(),
    };
    let is_other = with_vault(app.clone(), move |vault| match value {
        Some(value) => vault.set(&extension, &key, &value).map(|()| true),
        None => vault.remove(&extension, &key),
    })
    .await?;
    if is_other {
        let _ = app.emit(CHANGED_EVENT, changed);
    }
    Ok(())
}

#[tauri::command]
pub async fn secret_keys<R: Runtime>(app: AppHandle<R>, extension: String) -> Result<Vec<String>> {
    with_vault(app, move |vault| vault.names(&extension)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Fake {
        key: RefCell<Option<Vec<u8>>>,
        locked: bool,
    }

    impl KeyStore for Fake {
        fn read(&self) -> Result<Option<Vec<u8>>> {
            if self.locked {
                return Err(Error::new("EACCES", "locked"));
            }
            Ok(self.key.borrow().clone())
        }
        fn write(&self, key: &[u8]) -> Result<()> {
            *self.key.borrow_mut() = Some(key.to_vec());
            Ok(())
        }
    }

    fn folder(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("twominal-secrets-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn secrets_are_kept_encrypted_and_by_extension() {
        let dir = folder("kept");
        let store = Fake::default();
        let mut key = None;
        let mut vault = Vault {
            file: file(&dir),
            store: &store,
            key: &mut key,
        };
        assert_eq!(vault.get("a.one", "token").unwrap(), None);
        vault.set("a.one", "token", "hunter2 ✓").unwrap();
        vault.set("a.two", "token", "other").unwrap();
        assert_eq!(
            vault.get("a.one", "token").unwrap().as_deref(),
            Some("hunter2 ✓")
        );
        assert_eq!(vault.names("a.one").unwrap(), ["token"]);
        assert!(!std::fs::read_to_string(file(&dir))
            .unwrap()
            .contains("hunter2"));

        // After a start the key comes from the keychain again.
        let mut none = None;
        let mut again = Vault {
            file: file(&dir),
            store: &store,
            key: &mut none,
        };
        assert_eq!(
            again.get("a.two", "token").unwrap().as_deref(),
            Some("other")
        );
        assert!(again.remove("a.two", "token").unwrap());
        assert!(!again.remove("a.two", "token").unwrap());
        assert_eq!(again.get("a.two", "token").unwrap(), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_secret_belongs_to_one_extension_and_one_key() {
        let key = [7; KEY_LEN];
        let secret = encrypt(&key, "a.one", "token", "x").unwrap();
        assert_eq!(
            decrypt(&key, "a.one", "token", &secret).as_deref(),
            Some("x")
        );
        assert_eq!(decrypt(&key, "a.two", "token", &secret), None);
        assert_eq!(decrypt(&key, "a.onet", "oken", &secret), None);
        assert_eq!(decrypt(&[8; KEY_LEN], "a.one", "token", &secret), None);
        assert_eq!(decrypt(&key, "a.one", "token", "nonsense"), None);
    }

    #[test]
    fn nothing_is_written_without_the_keychain() {
        let dir = folder("locked");
        let store = Fake {
            locked: true,
            ..Default::default()
        };
        let mut key = None;
        let mut vault = Vault {
            file: file(&dir),
            store: &store,
            key: &mut key,
        };
        assert_eq!(vault.set("a", "b", "c").unwrap_err().code, "EACCES");
        assert!(!file(&dir).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
