# Third-party content

This repository holds the adapter that turns Jellyfin into a Dopame OS app (GPL-2.0, see `LICENSE`).
The built package also contains the following, downloaded at build time by `scripts/fetch.ts` at pinned
versions and checksums, each under its own licence:

| Content | Version | Licence | Source |
| --- | --- | --- | --- |
| Jellyfin server | 12.4 | GPL-2.0 | https://github.com/jellyfin/jellyfin (official linux-x64 build from repo.jellyfin.org) |
| Jellyfin web client | 12.4 | GPL-2.0 | https://github.com/jellyfin/jellyfin-web (inside the server build) |
| jellyfin-ffmpeg (ffmpeg, ffprobe) | 8.1.3-2, portable linux64 "gpl" build | GPL-3.0-or-later | https://github.com/jellyfin/jellyfin-ffmpeg |
| ICU (libicuuc, libicui18n, libicudata) | 72.1 (Debian 12 `libicu72`) | Unicode licence | https://icu.unicode.org |
| fontconfig | 2.14.1 (Debian 12 `libfontconfig1`) | MIT-style | https://www.freedesktop.org/wiki/Software/fontconfig |
| FreeType | 2.12.1 (Debian 12 `libfreetype6`) | FreeType Licence (FTL) or GPL-2.0 | https://freetype.org |
| Expat | 2.5.0 (Debian 12 `libexpat1`) | MIT | https://libexpat.github.io |
| libpng | 1.6.39 (Debian 12 `libpng16-16`) | libpng licence | http://www.libpng.org |
| Brotli | 1.0.9 (Debian 12 `libbrotli1`) | MIT | https://github.com/google/brotli |

The Debian `copyright` file of each library is copied into the package as `backend/vendor/lib/licenses/`.
The .NET runtime and the libraries inside the Jellyfin build carry their notices in that build.

The sample film in `sample-media/` is an excerpt of *Big Buck Bunny*, © 2008 Blender Foundation,
www.bigbuckbunny.org, licensed under Creative Commons Attribution 3.0; see `sample-media/README.md`.

Jellyfin is a trademark of the Jellyfin project. This app is not made or endorsed by the Jellyfin project.
