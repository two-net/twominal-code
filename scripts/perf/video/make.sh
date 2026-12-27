#!/bin/bash
# Makes the clips in this folder, which the runs in the app play (WB-18). They
# are kept in the repository, so only who wants others needs ffmpeg:
#
#   scripts/perf/video/make.sh
#
# Each second is of one colour, so that a picture tells the time. There are ten
# pictures in a second, which is no usual number: the player has to find it out.
set -euo pipefail
cd "$(dirname "$0")"

# The file, how it is written, and the colours.
make() {
  local out=$1 written=$2 inputs=() joined="" count=0
  shift 2
  for colour in "$@"; do
    inputs+=(-f lavfi -i "color=c=$colour:s=160x90:r=10:d=1")
    joined+="[${count}:v]"
    count=$((count + 1))
  done
  # shellcheck disable=SC2086
  ffmpeg -hide_banner -loglevel error -y "${inputs[@]}" -f lavfi -i "sine=f=330:d=$count" \
    -filter_complex "${joined}concat=n=$count:v=1:a=0,format=yuv420p[v];[$count:a]volume=0.05[a]" \
    -map "[v]" -map "[a]" $written -map_metadata -1 -fflags +bitexact "$out"
}

h264="-c:v libx264 -profile:v baseline -g 10 -crf 20 -c:a aac -b:a 32k -movflags +faststart"
make clip.mp4 "$h264" red lime blue yellow magenta cyan
# The same file, as if it was made again: longer, and the third second is another.
make again.mp4 "$h264" red lime white yellow magenta cyan black gray
make clip.webm "-c:v libvpx-vp9 -g 10 -b:v 50k -c:a libopus -b:a 24k" red lime blue

# As a screen is recorded: one picture for two seconds, and then one of each
# colour for a tenth of a second.
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "color=c=red:s=160x90:r=10:d=0.1" \
  $(for colour in lime blue yellow magenta cyan white; do echo "-f lavfi -i color=c=$colour:s=160x90:r=10:d=0.1"; done) \
  -filter_complex "[0:v][1:v][2:v][3:v][4:v][5:v][6:v]concat=n=7:v=1:a=0,setpts='if(eq(N,0),0,2+(N-1)/10)/TB',format=yuv420p[v]" \
  -map "[v]" -fps_mode vfr -c:v libx264 -profile:v baseline -g 1 -crf 20 -movflags +faststart -map_metadata -1 -fflags +bitexact screen.mp4
