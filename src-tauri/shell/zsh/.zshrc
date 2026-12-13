# See .zshenv. From here on $ZDOTDIR is the user's, so .zlogin is as well.

# The system's file has put the history beside this one.
if [[ ${HISTFILE-} == "$TWOMINAL_ZDOTDIR"/* ]]; then HISTFILE=${TWOMINAL_USER_ZDOTDIR:-$HOME}/${HISTFILE##*/}; fi
if [[ -n $TWOMINAL_USER_ZDOTDIR ]]; then ZDOTDIR=$TWOMINAL_USER_ZDOTDIR; else unset ZDOTDIR; fi
if [[ -f ${ZDOTDIR:-$HOME}/.zshrc ]]; then . "${ZDOTDIR:-$HOME}/.zshrc"; fi
. "${TWOMINAL_ZDOTDIR:h}/env.sh"
unset TWOMINAL_USER_ZDOTDIR TWOMINAL_ZDOTDIR

# The marks are those of VS Code's documentation: A and B around the prompt,
# E with the command line, C when it starts, D when it has ended, P for what
# else there is to know.
typeset -g __twominal_nonce=$TWOMINAL_SHELL_NONCE __twominal_running=
unset TWOMINAL_SHELL_NONCE

__twominal_mark() { builtin printf '\e]633;%s\a' "$1"; }
__twominal_escape() {
  emulate -L zsh
  REPLY=${1//\\/\\\\}
  REPLY=${REPLY//;/\\x3b}
  REPLY=${REPLY//$'\n'/\\x0a}
  REPLY=${REPLY//$'\r'/\\x0d}
  REPLY=${REPLY//$'\e'/\\x1b}
  REPLY=${REPLY//$'\a'/\\x07}
}
__twominal_preexec() {
  local REPLY
  __twominal_escape "$1"
  __twominal_mark "E;$REPLY;$__twominal_nonce"
  __twominal_mark C
  __twominal_running=1
}
__twominal_precmd() {
  local code=$? REPLY
  if [[ -n $__twominal_running ]]; then __twominal_mark "D;$code"; fi
  __twominal_running=
  __twominal_escape "$PWD"
  __twominal_mark "P;Cwd=$REPLY"
  # Themes make a new prompt each time, so this comes after them.
  if [[ $PS1 != *$'\e]633;A'* ]]; then PS1=$'%{\e]633;A\a%}'$PS1$'%{\e]633;B\a%}'; fi
}
typeset -ga precmd_functions preexec_functions
precmd_functions+=(__twominal_precmd)
preexec_functions+=(__twominal_preexec)
