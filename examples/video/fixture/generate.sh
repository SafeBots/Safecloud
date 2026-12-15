#!/usr/bin/env bash
# Generate the six-second synthetic VP8 media fixture with FFmpeg + libvpx.
# Run this only in a new output directory. The browser test uses the shipped bytes.
set -euo pipefail
dest="${1:?usage: bash generate.sh OUTPUT_DIRECTORY}"
mkdir "$dest"
cd "$dest"
ffmpeg -hide_banner -loglevel error -nostdin -f lavfi -i 'testsrc2=size=480x270:rate=12:duration=6' \
  -an -map 0:v:0 -c:v libvpx -threads 1 -flags:v +bitexact -fflags +bitexact \
  -g 24 -keyint_min 24 -b:v 200k -force_key_frames 'expr:gte(t,n_forced*2)' \
  -f webm_chunk -header header.webm -chunk_start_index 0 'part%d.webm'
test -s part0.webm && test -s part1.webm && test -s part2.webm && test ! -e part3.webm
