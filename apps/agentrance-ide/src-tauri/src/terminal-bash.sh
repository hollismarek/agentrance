# Loaded by the IDE as an interactive Bash rc file.
if [[ -r ~/.bashrc ]]; then
    source ~/.bashrc
fi

# PS0 is available in Bash 4.4 and later.
if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then
    PS0=$'\e]133;C\a'${PS0-}

    __agentrance_terminal_prompt() {
        local status=$?
        if [[ $PWD != *[[:cntrl:]]* ]]; then
            printf '\033]1337;CurrentDir=%s\007' "$PWD"
        fi
        printf '\033]133;A\007'
        return "$status"
    }

    if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); then
        PROMPT_COMMAND=(__agentrance_terminal_prompt "${PROMPT_COMMAND[@]}")
    else
        PROMPT_COMMAND="__agentrance_terminal_prompt${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
    fi
fi
