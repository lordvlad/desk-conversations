# Sound-event test clips

`clips.json` lists the real recordings `bun scripts/yamnet-eval.ts` runs the pinned YAMNet model (and the app's
windowing, category grouping and event tracker) on. They are **not committed**: the script downloads them from
Wikimedia Commons (`Special:FilePath/<file>`) into `$DC_CACHE_DIR` and needs `ffmpeg` to decode them. Each file's
licence and author is in `clips.json` (CC0 / public domain / CC BY / CC BY-SA); the page for a file is
`https://commons.wikimedia.org/wiki/File:<file>`. Redistribution of CC BY(-SA) clips would carry attribution
obligations, which is why only the list is versioned.

Entries with `"expect": null` are clips the model does not recognise as their nominal category (melodic doorbell
chime, melodic alarm-clock jingle, a 22 kHz 8-bit laugh); they are kept to document the model's limits and must
produce no spurious alert-category events.

## Recorded results (default thresholds, 2026-12-27)

| clip | expected | top YAMNet classes | tracked events |
| --- | --- | --- | --- |
| Electronic_doorbell | doorbell | Doorbell .42, Ding-dong .25 | doorbell 1.5 s (peak .99) |
| Sound_Effect_-_Door_Bell | doorbell | Doorbell .83, Ding-dong .77 | doorbell 0.0 s (.98) |
| Activated_fire_alarm_(sound) | alarm | Fire alarm .99, Alarm .97 | alarm 0.0 s (1.00) |
| Smoke_alarm | alarm | Alarm .77, Fire alarm .71 | alarm 1.9 s (1.00) |
| Sirene | alarm | Alarm .45, Siren .45 | alarm 0.0 s (1.00) |
| Beep_alarm_clock | alarm | Beep .27, Smoke detector .24 | alarm 0.5 s (.76) |
| Laughter | laughter | Laughter .21 | laughter 1.5 s (.64) |
| Laughter(s) | laughter | Laughter .17 | laughter 1.5 s (.88) |
| Giggle | laughter | Pets .22, Dog .20 | laughter 1.0 s (.48), dog 3.9 s (.79) |
| Applause | applause | Applause .92 | applause 0.5 s (1.00) |
| Barking_of_a_dog | dog | Dog .79 | dog 0.0 s (.90) |
| Crying_newborn_baby | baby | Crying .53, Baby cry .41 | baby 1.9 s (.96) |
| Doorbell-classic-dingdong | — | Music .39 | music only |
| Electronic_Alarmclocksound | — | Keyboard .30 | none |
| Laugh (22 kHz 8-bit) | — | Music .57 | none |

All 12 expected detections fire; the Giggle clip is detected as laughter but also raises a (false) dog event.
