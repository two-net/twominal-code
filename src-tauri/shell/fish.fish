# Twominal Code (SRS EXT-6). fish runs this after the user's files. It tells
# the terminal where commands start and end, with the marks of VS Code's
# documentation: A and B around the prompt, E with the command line, C when it
# starts, D when it has ended, P for what else there is to know.

status is-interactive; or exit 0

# The changes that extensions make to the environment; env.sh says how.
for line in (string split \n -- "$TWOMINAL_SHELL_ENV")
    set -l parts (string split -m 2 ' ' -- $line)
    test (count $parts) = 3; and string match -qr '^[A-Za-z_]\w*$' -- $parts[2]; or continue
    set -l name $parts[2]
    set -l value (printf '%b' $parts[3] | string collect -N)
    set -l now "$$name"
    switch $parts[1]
        case '='
            set -gx $name "$value"
        case '+'
            set -gx $name "$now$value"
        case '^'
            set -gx $name "$value$now"
        case '~'
            test (string sub -l (string length -- "$value") -- "$now") = "$value"; or set -gx $name "$value$now"
    end
end
set -e TWOMINAL_SHELL_ENV
set -g __twominal_nonce "$TWOMINAL_SHELL_NONCE"
set -e TWOMINAL_SHELL_NONCE

function __twominal_mark
    printf '\e]633;%s\a' $argv[1]
end
function __twominal_escape
    string replace -a \\ \\\\ -- $argv[1] | string replace -a ';' '\x3b' | string replace -a \r '\x0d' | string replace -a \e '\x1b' | string replace -a \a '\x07' | string join '\x0a'
end
function __twominal_status
    return $argv[1]
end

function __twominal_preexec --on-event fish_preexec
    __twominal_mark "E;"(__twominal_escape "$argv[1]")";$__twominal_nonce"
    __twominal_mark C
end
function __twominal_postexec --on-event fish_postexec
    __twominal_mark "D;$status"
end
function __twominal_cwd --on-event fish_prompt
    __twominal_mark "P;Cwd="(__twominal_escape "$PWD")
end

if functions -q fish_prompt
    functions -c fish_prompt __twominal_user_prompt
else
    function __twominal_user_prompt
    end
end
function fish_prompt
    set -l code $status
    __twominal_mark A
    __twominal_status $code
    __twominal_user_prompt
    __twominal_mark B
end
