# See .zshenv.
if [[ -n $TWOMINAL_USER_ZDOTDIR ]]; then ZDOTDIR=$TWOMINAL_USER_ZDOTDIR; else unset ZDOTDIR; fi
if [[ -f ${ZDOTDIR:-$HOME}/.zprofile ]]; then . "${ZDOTDIR:-$HOME}/.zprofile"; fi
TWOMINAL_USER_ZDOTDIR=${ZDOTDIR-}
ZDOTDIR=$TWOMINAL_ZDOTDIR
