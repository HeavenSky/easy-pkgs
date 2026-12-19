# Set up Easy Graph

**English** · [简体中文](../zh/docs/setup.md)

Use this guide to set up Easy Graph in VS Code 1.101 or later. For a Marketplace install, follow the [quick start](../README.md#get-started).

## Install a local build

To test unreleased changes, use Node.js 24 and pnpm in the repository's `packages/easy-graph` directory.

1. Install the locked dependencies:

    ```sh
    pnpm install --frozen-lockfile
    ```

2. Build the extension. The `artifact:` line gives the path to the VSIX file.

    ```sh
    pnpm run package
    ```

3. In the Extensions view, choose **... → Install from VSIX...** and select that file. Look for Easy Graph in your installed extensions.

## Bring over Git Graph settings

Easy Graph uses its own settings. Changing them doesn't change the settings of Git Graph or Git Graph 2.

1. Open `settings.json` and copy the Git Graph settings you want to keep. Change the prefix on the copies from `git-graph.` to `easy-graph.`.
2. Check **Feature Contributions** on the extension page for the available commands and settings. For replaced settings, see [Before you switch](../CHANGELOG.md#before-you-switch).

For Git behavior such as signing or fast-forwarding, check `easy-graph.builtin` first. A non-null value overrides Git for Easy Graph only. A missing or null key follows Git. Setting the object replaces its defaults, so retain the overrides you still need.

To start in the panel every time, set `easy-graph.viewLocation` to `panel`. Command titles, setting descriptions and extension messages support Simplified Chinese; the graph itself uses English.

## Configure GitLab.com avatars

If you enable `easy-graph.repository.commits.fetchAvatars`, GitLab.com avatar lookups can use the optional `EASY_GRAPH_GITLAB_COM_TOKEN` variable in the extension host's launch environment. Restart VS Code after changing it. Without a token the extension tries an anonymous lookup and can fall back to Gravatar.
