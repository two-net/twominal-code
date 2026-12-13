# Twominal Code (SRS EXT-6). zsh reads its files from $ZDOTDIR. This folder
# stands in for the user's, so that .zshrc can tell the terminal where
# commands start and end. Each file here runs the user's own first.

TWOMINAL_ZDOTDIR=$ZDOTDIR
if [[ -n $TWOMINAL_USER_ZDOTDIR ]]; then ZDOTDIR=$TWOMINAL_USER_ZDOTDIR; else unset ZDOTDIR; fi
if [[ -f ${ZDOTDIR:-$HOME}/.zshenv ]]; then . "${ZDOTDIR:-$HOME}/.zshenv"; fi
# It may have chosen another folder.
TWOMINAL_USER_ZDOTDIR=${ZDOTDIR-}
ZDOTDIR=$TWOMINAL_ZDOTDIR
