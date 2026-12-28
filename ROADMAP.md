# Roadmap

Ideas for later versions. The order is by value. Each item starts with a short
plan before any code.

## Distribution

- `openbot-terminal update`: the CLI asks GitHub for the latest release,
  downloads the asset for its platform, checks the SHA-256 hash, and replaces
  its own binary. It confirms before it replaces, and it never needs root.
- Homebrew: a `homebrew-tap` repository with one formula. Each release prints
  the SHA-256 hashes of its assets, so a formula update is one small commit. A
  later workflow can prepare that commit on each release.
- Signed binaries (minisign or cosign): `update` and package managers then
  verify the publisher, not only the hash.

## Remote mode

- Spectator sessions: watch the same server from more than one terminal. The
  server allows one live client session per account and server today, so this
  needs OpenBot server support first.
- Attachment paste errors that name the cause: no image on the clipboard, no
  reader for the clipboard flavor, or a file that moved.
