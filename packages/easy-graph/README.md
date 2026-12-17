# Easy Graph

**English** · [简体中文](./zh/README.md)

See every branch of your repository as a commit graph in VS Code, and rebase, merge, cherry-pick or reset right from it.

[![VS Marketplace](https://vsmarketplacebadges.dev/version-short/heavensky.easy-graph.svg?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=heavensky.easy-graph)
[![Installs](https://vsmarketplacebadges.dev/installs-short/heavensky.easy-graph.svg)](https://marketplace.visualstudio.com/items?itemName=heavensky.easy-graph)

When you need to move a fix between branches, find the commit, inspect its files and cherry-pick it from the same view. You don't need to copy a hash into a terminal or switch between a log and a diff tool.

![Branch lanes and the files changed by the selected commit](./media/screenshots/graph.png)

## Get started

Open a Git repository with at least one commit in VS Code 1.101 or later.

1. Install [Easy Graph](https://marketplace.visualstudio.com/items?itemName=heavensky.easy-graph). It can run alongside Git Graph and Git Graph 2.
2. Run **Easy Graph: View Easy Graph (git log)** from the Command Palette. The graph opens with your branches and commits.
3. Select a commit to see its changed files. Right-click the commit to see which Git actions are available.

## Work from the graph

- Find the commit that changed a file. Choose **Filter in Easy Graph** from the Explorer context menu, then narrow the results by author or message.
- Apply a series of fixes together. Select several single-parent commits and cherry-pick or revert them in one operation.
- Reorder a linear history by dragging commits in the interactive rebase editor. For ranges with merges, the graph offers Git's terminal editor to preserve the merge structure.
- Keep history visible as you edit. Run **Easy Graph: View Easy Graph in Panel** to move the graph out of the editor.

## When to use something else

If you only want to browse history, try VS Code's built-in Source Control Graph. If you want the upstream extension, install [Git Graph 2](https://marketplace.visualstudio.com/items?itemName=hansu.git-graph-2).

## Learn more

[Set up Easy Graph](./docs/setup.md) · [Edit commits and resolve conflicts](./docs/history.md) · [Changelog](./CHANGELOG.md)

## License

[MIT](./LICENSE.txt)
