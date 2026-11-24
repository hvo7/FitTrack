# FitTrack installation workflow

The user runs `C:\Users\henry\AppData\Local\Programs\FitTrack\FitTrack.exe` and
explicitly wants current and future app updates delivered to that installation.
Keep source changes in this repository, then update that installed app as part
of completing app changes. Do not stop after producing a web build.

- Run relevant tests and prepare the local release with `npm run package:installed`.
- `npm run update:installed` runs unit tests, packages both environments, and invokes
  `tools/install-local.ps1` for the designated installation. Request tool-level
  filesystem escalation when required; the user has designated this destination.
- The installer closes FitTrack gracefully, backs up `resources/app.asar`, replaces
  only that archive, verifies checksums, and relaunches the existing executable.
- Preserve the existing configuration, Electron session, and data origin. Local
  releases serve bundled assets at the existing app origin so account and diary
  storage remain available. Do not delete profile data or switch to another origin.
- Verify the installed app opens the new release. Publishing to GitHub Pages is
  separate and is not required for this installation workflow.
