# Choose registries, proxies and the cache

**English** · [简体中文](../zh/docs/registry.md)

Use the default public registry selection for automatic retries, or configure a private registry for your packages. Both `np` and `np-x install` use the proxy and CA settings below.

## Use the registry and network options

| Option                                       | Meaning                                                                                                                                                                                                                     |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-r, --registry=<url>`                       | Registry to install from; without it, `npm_registry`, `~/.nprc` and `.npmrc` / `npm_config_registry` are tried in this order; the five public registries still switch automatically, any other registry turns switching off |
| `--probe-cache=<minutes>`                    | How long to reuse the last speed probe, default 5; `0` probes every time                                                                                                                                                    |
| `--proxy=<url>`, `--https-proxy=<url>`       | http / https proxy, also passed to install scripts, node-gyp and git                                                                                                                                                        |
| `--noproxy=<host>[,<host>]`                  | Hosts that bypass the proxy                                                                                                                                                                                                 |
| `--cafile=<file>`                            | CA certificate for https requests; a relative path is resolved against the current directory                                                                                                                                |
| `--strict-ssl`, `--no-strict-ssl`            | Verify certificates or not, verified by default; `--strict-ssl` overrides an inherited `npm_config_strict_ssl=false`                                                                                                        |
| `--registry-only`                            | Fail when any package comes from git or a remote URL                                                                                                                                                                        |
| `--forbidden-licenses=<license>[,<license>]` | Fail when any package uses one of these licenses                                                                                                                                                                            |

Without proxy options, easy-np reads `npm_config_*`, then `~/.nprc`, then `HTTP_PROXY` and similar variables (lowercase too); see [Configure easy-np](configuration.md).

## Use the cache options

| Option             | Meaning                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `--offline`        | Read packages from disk cache without installer requests; scripts may access the network. Git and tarball URLs are unsupported by easy-np |
| `--prefer-offline` | Use cached manifests without revalidating them; only packages missing from the cache go to the network                                    |
| `--refresh-cache`  | Ignore the cached manifests and tgz files, download again and overwrite them                                                              |
| `--no-cache`       | Use neither the disk cache nor the probe cache; cannot be combined with `--offline`                                                       |

## Let easy-np switch public registries

Without a private registry, easy-np chooses among five public registries: npm (`registry.npmjs.org`), yarn (`registry.yarnpkg.com`), alibaba (`registry.npmmirror.com`), tencent (`mirrors.tencent.com/npm`) and huawei (`mirrors.huaweicloud.com/repository/npm`).

- You name a registry with `--registry`, `npm_registry`, `~/.nprc` or `.npmrc` / `npm_config_registry`; for example, when the project `.npmrc` sets a private registry, both entry points install from it.
- Naming one of the five public registries puts it first; the other two still come from the probe.
- Naming a private registry turns switching off completely; a registry set for one scope turns switching off only for that scope.
- Choosing: at the start of each run easy-np requests the same small file from every registry and remembers the first three that answer, in order; if fewer than three answer, the list above fills the gap. The result is saved in `~/.np_tarball/np-probe.json` (shared with easy-npd) and reused for 5 minutes by default.
- Retrying: a failed manifest or tgz request is retried on these three registries in order, for at most 2 rounds, so at most 6 attempts including the first.
- Binary downloads: easy-np chooses only between the npmmirror binary mirror and the official addresses, ordered by the same probe. When an install script fails to download a binary or Node.js headers, the two are tried in turn, at most 4 attempts including the first. When no probe runs because you named a public registry or work offline, binaries follow the first registry: npm and yarn use the official addresses, the others use the mirror.
- Mirror lag: when a mirror's manifest lacks the version to install, easy-np fetches it from the official npm registry.

## Reuse extracted files

Both installers default to `archive`: they cache metadata and tarballs and extract from `.tgz` when needed, without reading or writing persistent extracted trees. Switching modes does not remove old caches or change installed files. easy-npd stages package contents while planning dependencies and cleans up its own staging directory on completion or installation errors.

On supported local disks, both installers share `np.db` in the cache directory. A single writer indexes large anonymous public manifests and records public mirror probe results, eligible archive and tree sizes, and approximate last use. Projects read independently; the index never replaces file verification or script approval. If the index is unavailable, the installers read JSON.

Before going offline, install once online with the current version. Tarballs with only the old SHA-1 filenames cannot be reused.

Run `np-x install --cache-mode=expanded` to cache extracted files, or set `cache-mode=expanded` in `~/.nprc`. The command line overrides `np_cache_mode`, which overrides `~/.nprc`. Use `np-x config get cache-mode` to check the setting and `--cache-mode=archive` to switch back for one run. `--no-cache` overrides both modes and cannot be combined with `--offline`.

In `expanded` mode both installers share original files in `np-store/v1` under the cache directory. Only public registry archives with a strong integrity digest, a known source and a tree that can be copied safely qualify. The extra layer takes disk space and **keeps the original `.tgz` files**. Use a cache directory that only you control. Never restore it from an untrusted shared volume.

- New projects use copy-on-write when available and independent copies otherwise, never hard links to cached files. Edits, binary mirror patches and install scripts cannot change the shared tree. Script approval and build results stay local to each project.
- Private registries, authenticated archives, signed URLs, weak digests, Git and local paths bypass this layer. Missing archives and invalid cache records follow the existing integrity and offline rules.
- The installer can prefetch metadata and archives for required dependencies from public registries. Prefetch never installs packages, runs scripts or decides the final version. `--offline` disables prefetch. The new layer never bypasses an existing `--refresh-cache` request. `--no-cache` disables this layer, prefetch and the incremental index.

Run `np-x install --cache-mode=expanded --detail` to inspect reuse. `[store] miss` indicates a miss. A hit shows the copy method: `clone` means the filesystem confirmed a clone, `native` means the system copy tool may have fallen back, and `copy` means a regular copy. `[graph]` marks branches skipped after checking the lock, source, installation state and links. Branches requiring scripts, peer resolution or additional validation still use the normal installer. Do not commit `state.db` in `node_modules`.

## Where the cache lives

- easy-np shares `~/.nprc` and the disk cache `~/.np_tarball` with easy-npd; all public registries share one cache, so switching registries does not download again.
- When a dependency script running in the background fails, its command and full output are written to `np-script-logs/<time>-<name>@<version>-<random>.log` in the cache directory, and the error ends with that path.
- With `--no-cache`, these logs go to `np_cache`, `npm_config_cache` or `~/.np_tarball`, in that order.
- Logs older than 7 days are deleted the next time a log is written.
- A damaged tgz in the cache is deleted and downloaded again.
