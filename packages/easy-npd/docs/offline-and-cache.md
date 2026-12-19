# Install offline and manage the cache

**English** · [简体中文](../zh/docs/offline-and-cache.md)

`--offline` installs packages from the disk cache without installer network requests, as long as the packages were installed online once; install scripts may still access the network. Other flags control how npd uses the cache.

## Install offline

1. While online, install the project once with `npd` or `npd-x install`. Expected: the manifests and tarballs are now in the disk cache.
2. Offline, run `npd-x install --offline`. Expected: npd reads packages from the disk cache and sends no installer requests, not even the registry probe.

- If a manifest or tarball is missing from the cache, the install fails at once without retrying.
- Git packages and tarball url dependencies always fail offline.
- The list of binary mirror settings that npd passes to install scripts (the `binary-mirror-config` package) normally comes from the registry; offline, npd uses the copy installed with it.
- `--offline` cannot be combined with `--no-cache`.

## Choose how the cache is used

npd uses the disk cache by default and revalidates cached manifests online; these flags change that.

| Flag               | Effect                                                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `--offline`        | Read packages from disk cache without installer requests; see above                                |
| `--prefer-offline` | Use cached manifests without revalidating them; go online only for packages missing from the cache |
| `--refresh-cache`  | Ignore the cached manifests and tarballs, download again and overwrite them                        |
| `--no-cache`       | Use neither the disk cache nor the probe cache                                                     |

- `--production` uses the disk cache like any other install.
- npd deletes a corrupt tarball in the cache and downloads it again.

## Reuse extracted files

Both installers default to `archive`: they cache metadata and tarballs and extract from `.tgz` when needed, without reading or writing persistent extracted trees. Switching modes does not remove old caches or change installed files. easy-npd stages package contents while planning dependencies and cleans up its own staging directory on completion or installation errors.

On supported local disks, both installers share `np.db` in the cache directory. A single writer indexes large anonymous public manifests and records public mirror probe results, eligible archive and tree sizes, and approximate last use. Projects read independently; the index never replaces file verification or script approval. If the index is unavailable, the installers read JSON.

Before going offline, install once online with the current version. Tarballs with only the old SHA-1 filenames cannot be reused.

Run `npd-x install --cache-mode=expanded` to cache extracted files, or set `cache-mode=expanded` in `~/.nprc`. The command line overrides `np_cache_mode`, which overrides `~/.nprc`. Use `npd-x config get cache-mode` to check the setting and `--cache-mode=archive` to switch back for one run. `--no-cache` overrides both modes and cannot be combined with `--offline`.

In `expanded` mode both installers share original files in `np-store/v1` under the cache directory. Only public registry archives with a strong integrity digest, a known source and a tree that can be copied safely qualify. The extra layer takes disk space and **keeps the original `.tgz` files**. Use a cache directory that only you control. Never restore it from an untrusted shared volume.

- New projects use copy-on-write when available and independent copies otherwise, never hard links to cached files. Edits, binary mirror patches and install scripts cannot change the shared tree. Script approval and build results stay local to each project.
- Private registries, authenticated archives, signed URLs, weak digests, Git and local paths bypass this layer. Missing archives and invalid cache records follow the existing integrity and offline rules.
- The installer can prefetch metadata and archives for required dependencies from public registries. Prefetch never installs packages, runs scripts or decides the final version. `--offline` disables prefetch. The new layer never bypasses an existing `--refresh-cache` request. `--no-cache` disables this layer, prefetch and the incremental index.

Run `npd-x install --cache-mode=expanded --detail` to inspect reuse. `[store] miss` indicates a miss. A hit shows the copy method: `clone` means the filesystem confirmed a clone, `native` means the system copy tool may have fallen back, and `copy` means a regular copy. `[graph]` marks branches skipped after checking the lock, source, installation state and links. Branches requiring scripts, peer resolution or additional validation still use the normal installer. Do not commit `state.db` in `node_modules`.

## Find the cache

The cache folder is `~/.np_tarball` by default; `np_cache` or `npm_config_cache` moves it, and `np_cache` wins when both are set.

- easy-np uses the same `~/.nprc` and the same cache folder.
- Manifests of the public registries are cached under the npm registry address, so they are shared across registries.
- `np-probe.json` holds the registry probe result, see [Choose registries and network settings](registry.md#let-npd-switch-public-registries).
- `npd-node-gyp/` holds node-gyp installs, see [Run on older Node.js and build native modules](node-versions.md).
- `np-script-logs/<time>-<name>@<version>-<random>.log` holds the command and full output of each failed background install script; the error message ends with `script output: <path>`.
- With `--no-cache`, script logs still go to the folder from `np_cache`, `npm_config_cache` or `~/.np_tarball`.
- Script logs older than 7 days are deleted the next time a log is written.
