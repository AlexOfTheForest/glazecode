# Packages for Linux stores

Both packages repackage the release's `Glazecode-linux-x64-<version>.tar.gz`, so they never build anything themselves.
After a release, update them with:

```sh
node build/packages.js 0.5.1 "One line on what's new"
```

It takes the version, download address and checksums from the published release (GitHub lists each file's SHA-256), so nothing is downloaded.

## AUR (`aur/`)

Arch Linux users install it with `yay -S glazecode-bin` once it's published.

1. Make an account on [aur.archlinux.org](https://aur.archlinux.org/register) and add an SSH public key to it.
2. Publish:
   ```sh
   git clone ssh://aur@aur.archlinux.org/glazecode-bin.git
   cp packaging/aur/PKGBUILD packaging/aur/.SRCINFO packaging/aur/glazecode.desktop glazecode-bin/
   cd glazecode-bin && git add . && git commit -m "glazecode-bin <version>" && git push
   ```
3. For each new release: run `build/packages.js`, copy the three files again, commit and push.

## Flathub (`flathub/`)

The app ID is `io.github.alexoftheforest.Glazecode` (Flathub checks that it belongs to this GitHub account).

1. Fork [flathub/flathub](https://github.com/flathub/flathub) and branch off `new-pr`.
2. Add the files in `flathub/` to the root of the fork, and open a pull request against `new-pr` titled "Add io.github.alexoftheforest.Glazecode".
3. A reviewer builds it and may ask for changes. Once merged, Flathub creates a repository for the app; later updates are pull requests there.
   `x-checker-data` lets Flathub's bot open those update pull requests by itself when a new release appears.

Known limit: inside Flatpak, the integrated terminal and Glazecode's own checks and Run button run in the sandbox, which doesn't see compilers installed on the system (the VSCodium Flatpak has the same limit). Ollama works, since Glazecode talks to it over the network. In the terminal, `flatpak-spawn --host <command>` reaches the system, which the `org.freedesktop.Flatpak` permission allows. For Python, Rust and the other languages, the AUR package, the `.deb` or the `.tar.gz` is the better choice.
