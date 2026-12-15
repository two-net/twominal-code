#!/bin/sh
# Installs Twominal Code on macOS from the latest release on GitHub:
#
#   curl -fsSL https://raw.githubusercontent.com/two-net/twominal-code/main/install.sh | sh
#
# The app is not signed by Apple, so macOS blocks a copy that a browser
# downloaded: the browser marks it as coming from the internet. curl does not,
# so the copy this script installs opens. Run it again to update.
# TWOMINAL_VERSION=0.1.0 installs that version instead of the latest.

set -eu

repo=two-net/twominal-code
app="Twominal Code.app"

fail() {
	printf 'Twominal Code was not installed: %s\n' "$*" >&2
	exit 1
}

cleanup() {
	if [ -n "${mnt:-}" ]; then
		hdiutil detach -quiet "$mnt" 2>/dev/null || hdiutil detach -quiet -force "$mnt" 2>/dev/null || true
	fi
	rm -rf "$tmp"
}

# In a function, so that nothing runs before curl has passed on the whole script.
main() {
	[ "$(uname -s)" = Darwin ] ||
		fail "this script is for macOS. The other installers are on https://github.com/$repo/releases/latest"
	# Under Rosetta uname says x86_64, so ask about the processor itself.
	[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] ||
		fail "it is built for Macs with Apple silicon only."

	version=${TWOMINAL_VERSION:-}
	if [ -z "$version" ]; then
		latest=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$repo/releases/latest") ||
			fail "GitHub could not be reached."
		case $latest in
		*/releases/tag/v*) version=${latest##*/} ;;
		*) fail "there is no release yet." ;;
		esac
	fi
	version=${version#v}
	base="https://github.com/$repo/releases/download/v$version"
	dmg="Twominal-Code_${version}_aarch64.dmg"

	# Where it already is. Otherwise /Applications, if this user may write there.
	if [ -d "$HOME/Applications/$app" ] && [ ! -d "/Applications/$app" ]; then
		dir=$HOME/Applications
	elif [ -w /Applications ]; then
		dir=/Applications
	else
		dir=$HOME/Applications
	fi
	if pgrep -qf "$dir/$app/Contents/"; then
		fail "it is running. Quit Twominal Code, then run this again."
	fi

	tmp=$(mktemp -d "${TMPDIR:-/tmp}/twominal-code.XXXXXX")
	trap cleanup EXIT
	trap 'exit 130' HUP INT TERM

	printf 'Downloading Twominal Code %s\n' "$version"
	curl -fL --progress-bar -o "$tmp/$dmg" "$base/$dmg" ||
		fail "$base/$dmg could not be downloaded."
	curl -fsSL -o "$tmp/SHA256SUMS" "$base/SHA256SUMS" ||
		fail "$base/SHA256SUMS could not be downloaded."
	want=$(awk -v name="$dmg" '$2 == name || $2 == "*" name { print $1 }' "$tmp/SHA256SUMS")
	have=$(shasum -a 256 "$tmp/$dmg" | awk '{ print $1 }')
	[ -n "$want" ] && [ "$want" = "$have" ] ||
		fail "the download does not match its checksum in SHA256SUMS."

	mnt=$tmp/dmg
	hdiutil attach -quiet -nobrowse -noautoopen -readonly -mountpoint "$mnt" "$tmp/$dmg" ||
		fail "the disk image could not be opened."
	ditto "$mnt/$app" "$tmp/$app"
	hdiutil detach -quiet "$mnt"
	mnt=
	# A shell inside a sandboxed app marks what it writes as from the internet too.
	xattr -dr com.apple.quarantine "$tmp/$app" 2>/dev/null || true
	# macOS calls an app damaged if its seal does not fit what is in it.
	codesign --verify --deep --strict "$tmp/$app" 2>/dev/null ||
		fail "the app's seal does not fit what is in it."

	mkdir -p "$dir"
	rm -rf "${dir:?}/$app"
	mv "$tmp/$app" "$dir/$app"
	# Until macOS has seen the app, open -a, Spotlight and Open With do not know it.
	/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$dir/$app" 2>/dev/null || true

	printf 'Twominal Code %s is in %s.\n' "$version" "$dir"
	printf 'Open it from there, or with: open -a "Twominal Code"\n'
}

main "$@"
