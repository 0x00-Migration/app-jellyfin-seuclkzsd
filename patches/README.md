# patches/

There are no source patches: this app ships the official release builds of Jellyfin 12.4 and
jellyfin-ffmpeg 8.1.3-2 unchanged in behaviour, and does not rebuild them. `upstream/jellyfin` and
`upstream/jellyfin-web` are pinned to the same tag for reference.

What is changed, and where:

| Change | Where |
| --- | --- |
| The dynamic loader path in the ELF header of `jellyfin`, `ffmpeg` and `ffprobe` (27 bytes, in place) | `scripts/fetch.ts`, `patchLoader` |
| `index.html` of the web client: four tags added when it is served (a guard script, the adapter's module, a style sheet, the start-up notice and the wait script) | `src/server.ts`, `indexHtml` |
| The web client's big style sheet: the CJK `@font-face` rules are served as separate sheets | `src/fonts.ts` |
| Two API answers of Jellyfin's folder dialog (`/Environment/Drives`, `/Environment/DefaultDirectoryBrowser`): the user's media folders and the sample library are put first | `src/features.ts`, `rewriteBrowse` |
| Everything else is added next to the web client at run time, without touching its files | `public/acde-page/` |

The README's "改了什么" section says why each one is there.
