#!/usr/bin/env bash
# Keeps every core busy, as neighbouring tests do.
for _ in 1 2 3 4; do node -e "for(;;){}" & done
