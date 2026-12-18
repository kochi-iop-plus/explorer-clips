# Explorer Clips

Working in a repository with a hundred folders, but only using three of them this week? Pin those to a **Clips** view inside the Explorer and keep the one you are working on at the top.

![The Clips view: the current folder has a star and comes first](media/clips.png)

[日本語の説明はこちら](#日本語)

## Features

- **Lives in the Explorer.** No extra icon in the Activity Bar. Expand a pinned folder and open its files right there.
- **Current folder first.** Click the star and that item moves to the top and stays there.
- **Drag and drop.** Drag items in from the Explorer, and drag to reorder.
- **Right-click menu.** Reveal in the Explorer tree, open in a terminal, download (when connected to a remote machine), copy the path, change the display name.
- **Thumbnail grid.** Right-click a folder (in Clips or the Explorer) and choose **Show Thumbnails**. Click a picture to open it beside the grid in VS Code's usual image preview; Ctrl/Cmd+click keeps it open in its own tab. Then Left/Right show the previous or next image, from the grid or from the image itself. Thumbnails are made on the machine the folder is on, so over Remote-SSH only small images cross the network.
- **Light on large repositories.** Only the folders you expand in the view are read and watched.

## Getting started

1. Right-click a folder or file in the Explorer and choose **Add to Clips**.
2. The view first appears at the bottom of the Explorer. Drag its **Clips** header above your folder tree. VS Code remembers the position.

## Good to know

- Clips are saved in `.vscode/clips.json`. Commit it to share them with your team, or add it to `.gitignore` to keep them to yourself.
- In a multi-root workspace each folder has its own `clips.json`, and reordering works within one folder.
- To create, rename or delete files, use **Reveal in Explorer Tree** and work there.
- `files.exclude` is respected for patterns based on a name, such as `**/.git` or `**/*.pyc`. Patterns with folders or braces, and `.gitignore`, are not applied.
- Thumbnail grid: PNG and JPEG are shrunk to 512 px and cached (up to about 200 MB, in the extension's storage on the machine the folder is on). Small files, and GIF, WebP, BMP, SVG, ICO and AVIF, are shown as they are. Images over 40 megapixels are not decoded and show an icon; click to open them. Up to 2000 images are listed.
- The extension collects no data and makes no network requests.

## 日本語

よく使うフォルダやファイルを、エクスプローラー内の「クリップ」欄に固定表示する拡張です。いま作業中のものは ☆ を押すと先頭に固定されます。

1. ツリーでフォルダやファイルを右クリックし、「クリップに追加」を選びます。
2. 欄は最初、エクスプローラーの一番下に出ます。見出しの「クリップ」をフォルダツリーの上へドラッグしてください。位置は VS Code が覚えます。

- 欄の中でフォルダを展開し、ファイルを直接開けます。並べ替えはドラッグです。
- SSH などで別のマシンにつないでいるときは、右クリックからダウンロードできます。
- フォルダを右クリックして「サムネイル一覧」を選ぶと、画像をグリッドで並べます（クリップ欄とエクスプローラーのどちらからでも）。画像をクリックすると、グリッドの右隣に VS Code のふつうの画像表示で開きます。Ctrl（Mac は Cmd）を押しながらクリックすると、タブとして残ります。開いたあとは ← → で前後の画像に替わります（グリッドでも画像の表示でも）。
- サムネイルはフォルダがあるマシンの上で作るので、SSH でつないでいても、手元へ送るのは小さな画像だけです。PNG と JPEG は長辺 512px に縮めて保存します（約 200 MB まで）。小さなファイルと GIF・WebP・BMP・SVG・ICO・AVIF は元の画像をそのまま表示します。4000 万画素を超える画像は読み込まずにアイコンを出します（クリックすれば開けます）。並べるのは 2000 枚までです。
- 内容は `.vscode/clips.json` に保存されます。チームで共有するならコミットし、自分だけで使うなら `.gitignore` に加えてください。
- ファイルの新規作成・改名・削除は、「ツリーで表示」で移ってから行います。
- データの収集や外部との通信は行いません。

## License

MIT © 株式会社 高知IoPプラス
