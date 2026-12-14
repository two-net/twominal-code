# Twominal Code, for bash and zsh: the changes that extensions make to the
# environment, once the user's own files are done with it (SRS EXT-6).
# Each line has what to do, the variable and the value, escaped for `%b`:
# "=" sets it, "+" appends, "^" prepends, "~" prepends unless it is there.

__twominal_env() {
  local line op name value now
  while IFS= read -r line; do
    op=${line%% *} line=${line#* }
    name=${line%% *} line=${line#* }
    case $name in '' | *[!A-Za-z0-9_]* | [0-9]*) continue ;; esac
    builtin printf -v value '%b' "$line"
    # Windows writes it as "C:\a;D:\b", and these shells as "/c/a:/d/b".
    case $name:${OSTYPE-} in
    PATH:msys* | PATH:cygwin*)
      case $value in *';') now=: ;; *) now= ;; esac
      line=$(cygpath -u -p -- "${value%;}" 2>/dev/null) && value=$line$now
      ;;
    esac
    eval "now=\${$name-}"
    case $op in
    '=') now=$value ;;
    '+') now=$now$value ;;
    '^') now=$value$now ;;
    '~') case $now in "$value"*) ;; *) now=$value$now ;; esac ;;
    *) continue ;;
    esac
    export "$name=$now"
  done <<TWOMINAL_END
${TWOMINAL_SHELL_ENV-}
TWOMINAL_END
}
if [ -n "${TWOMINAL_SHELL_ENV-}" ]; then __twominal_env; fi
unset -f __twominal_env
unset TWOMINAL_SHELL_ENV
