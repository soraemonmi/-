# BEAT DROP

A browser rhythm game for your own music. Upload a local MP3/MP4 or use a YouTube embed, generate a chart, edit and export it, practise sections, save local records, and race ghosts with other connected players.

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:10000`.

## Features

- Local MP3/MP4 playback and client-side onset-based chart generation
- YouTube player support with manually configured BPM and offset
- 4–7 lanes, five more approachable difficulty presets, tap/hold/flick notes
- Fullscreen play, direct taps on the judgement line, translucent MP4/YouTube video backdrop
- 20ms onset analysis, adjustable judgement timing, one input consumes at most one note
- Note-hit sound effects and full-length playback through the audio/video ending
- Practice speed, section loop, pause and restart
- Chart editor and JSON import/export
- Four colour themes, local score history and online score boards
- Socket.IO ghost progress races

## Important notes

- Local audio/video is never uploaded to the server. Only a chart key, nickname, score, and live ghost progress are sent for online features.
- YouTube playback uses the official embedded player. Audio analysis is not performed on YouTube streams; set BPM and offset yourself.
- Online boards are held in server memory and reset when the service restarts. Personal bests remain in this browser's local storage.
- Use music you have permission to play. BEAT DROP is an independent fan-made style rhythm-game project and is not affiliated with any music-game publisher.