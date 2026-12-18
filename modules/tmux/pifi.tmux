#!/usr/bin/env bash
DIR="$(cd "$(dirname "$0")" && pwd)"
tmux set-hook -g session-created "run-shell -b 'PIFI_TMUX_SESSION=#{hook_session_name} sh $DIR/pifi-tmux.sh daemon --ensure'"
tmux bind-key S new-window -c "#{pane_current_path}" "sh $DIR/pifi-tmux.sh tui"
tmux run-shell -b "sh $DIR/pifi-tmux.sh daemon --ensure"
