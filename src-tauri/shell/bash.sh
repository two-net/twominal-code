# Twominal Code (SRS EXT-6). Runs in place of the user's files, and runs
# those first. Then it tells the terminal where commands start and end, with
# the marks of VS Code's documentation: A and B around the prompt, E with the
# command line, C when it starts, D when it has ended, P for what else there
# is to know. It has to work in the bash 3.2 of macOS.

if [ -n "${TWOMINAL_SHELL_LOGIN-}" ]; then
  unset TWOMINAL_SHELL_LOGIN
  if [ -r /etc/profile ]; then . /etc/profile; fi
  if [ -r ~/.bash_profile ]; then
    . ~/.bash_profile
  elif [ -r ~/.bash_login ]; then
    . ~/.bash_login
  elif [ -r ~/.profile ]; then
    . ~/.profile
  fi
elif [ -r ~/.bashrc ]; then
  . ~/.bashrc
fi
. "${BASH_SOURCE[0]%/*}/env.sh"

__twominal_nonce=${TWOMINAL_SHELL_NONCE-}
unset TWOMINAL_SHELL_NONCE
# "ready" after a prompt, "running" from a command to the next prompt.
__twominal_state=
__twominal_entry=

# The folder as Windows knows it, where bash runs there (Git Bash, Cygwin).
__twominal_where() {
  case ${OSTYPE-} in
  msys* | cygwin*)
    if [ "$PWD" != "${__twominal_pwd-}" ]; then
      __twominal_pwd=$PWD
      __twominal_native=$(cygpath -w -- "$PWD" 2>/dev/null) || __twominal_native=$PWD
    fi
    ;;
  *) __twominal_native=$PWD ;;
  esac
}
__twominal_mark() { builtin printf '\e]633;%s\a' "$1"; }
__twominal_escape() {
  # Patterns in variables mean the same in every version of bash.
  local from='\' to='\\'
  __twominal_text=${1//"$from"/"$to"}
  from=';' to='\x3b' && __twominal_text=${__twominal_text//"$from"/"$to"}
  from=$'\n' to='\x0a' && __twominal_text=${__twominal_text//"$from"/"$to"}
  from=$'\r' to='\x0d' && __twominal_text=${__twominal_text//"$from"/"$to"}
  from=$'\e' to='\x1b' && __twominal_text=${__twominal_text//"$from"/"$to"}
  from=$'\a' to='\x07' && __twominal_text=${__twominal_text//"$from"/"$to"}
}

# $1: the first simple command of the line, as bash has read it.
__twominal_preexec() {
  if [ "$__twominal_state" != ready ]; then return; fi
  __twominal_state=running
  local entry line
  entry=$(HISTTIMEFORMAT= builtin history 1 2>/dev/null)
  line=$1
  if [[ $entry =~ ^[[:space:]]*[0-9]+[[:space:]*][[:space:]](.*)$ ]]; then
    # A line that the history leaves out, such as one that starts with a
    # space, is not the last one in there.
    if [ "$entry" != "$__twominal_entry" ] || [[ ${BASH_REMATCH[1]} == *"$1"* ]]; then line=${BASH_REMATCH[1]}; fi
  fi
  __twominal_escape "$line"
  __twominal_mark "E;$__twominal_text;$__twominal_nonce"
  __twominal_mark C
}
# $1: how the last command ended.
__twominal_precmd() {
  local entry
  entry=$(HISTTIMEFORMAT= builtin history 1 2>/dev/null)
  # bash says nothing before it runs a line that is only "( ... )".
  if [ "$entry" != "$__twominal_entry" ]; then __twominal_preexec ""; fi
  __twominal_entry=$entry
  if [ "$__twominal_state" = running ]; then __twominal_mark "D;$1"; fi
  __twominal_where
  __twominal_escape "$__twominal_native"
  __twominal_mark "P;Cwd=$__twominal_text"
  case $PS1 in
  *'\e]633;A'*) ;;
  *) PS1='\[\e]633;A\a\]'$PS1'\[\e]633;B\a\]' ;;
  esac
  __twominal_state=ready
}

if [ -n "${bash_preexec_imported-}${__bp_imported-}" ]; then
  # The user has a library for this; two would be in each other's way.
  __twominal_after() { __twominal_precmd "$?"; }
  precmd_functions+=(__twominal_after)
  preexec_functions+=(__twominal_preexec)
else
  __twominal_status() { return "$1"; }
  # What the user had there. From bash 5.1 on it can be a list.
  __twominal_commands=("${PROMPT_COMMAND[@]}")
  __twominal_prompt() {
    local code=$? command state=$__twominal_state
    __twominal_state=prompt
    for command in "${__twominal_commands[@]}"; do
      __twominal_status "$code"
      builtin eval "$command"
    done
    __twominal_state=$state
    __twominal_precmd "$code"
    return "$code"
  }
  unset PROMPT_COMMAND
  PROMPT_COMMAND=__twominal_prompt

  __twominal_trap=$(trap -p DEBUG)
  if [ -n "$__twominal_trap" ]; then
    __twominal_trap=${__twominal_trap#trap -- }
    builtin eval "__twominal_trap=${__twominal_trap% DEBUG}"
  fi
  __twominal_debug() {
    # Completion and keys that run something are no commands of the user's.
    if [ -z "${COMP_LINE-}${READLINE_LINE-}" ] && [ "$1" != __twominal_prompt ]; then __twominal_preexec "$1"; fi
    if [ -n "$__twominal_trap" ]; then builtin eval "$__twominal_trap"; fi
  }
  trap '__twominal_debug "$BASH_COMMAND"' DEBUG
fi
