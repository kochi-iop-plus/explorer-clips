# Explorer Clips

Working in a repository with a hundred folders, but only using three of them this week? Pin those to a **Clips** view inside the Explorer and keep the one you are working on at the top.

![The Clips view: the current folder has a star and comes first](media/clips.png)

[日本語の説明はこちら](#日本語)

## Features

- **Lives in the Explorer.** No extra icon in the Activity Bar. Expand a pinned folder and open its files right there.
- **Current folder first.** Click the star and that item moves to the top and stays there.
- **Drag and drop.** Drag items in from the Explorer, and drag to reorder.
- **Sorting.** The sort button at the top of Clips switches between clip order (as added or dragged), name (A to Z, Z to A) and date modified (oldest or newest first). It applies to the list and to the folders opened in it; the current item stays on top and folders come before files. By date, a folder is placed by the newest file anywhere inside it, leaving out `node_modules`, `.git`, Python environments and caches, and `files.exclude`. This is looked up in the background, so the order may settle a moment later. The order follows changes made by other programs by itself, also deep inside closed folders: usually within about a second, and for changes VS Code does not report (such as in folders just made several levels at once, or on network drives) by looking now and then while Clips is on show. Turn off `explorerClips.sortFoldersByNewestFile` to use the folder's own date. Dragging reorders only in clip order.
- **Right-click menu.** Reveal in the Explorer tree, open in a terminal, download (when connected to a remote machine), copy the path, change the display name.
- **Copy and move.** **Copy**, **Cut** and **Paste** in the right-click menu (or Ctrl+C / Ctrl+X / Ctrl+V) copy or move the files and folders themselves into a folder in Clips. Existing names ask whether to overwrite, keep both or skip; folders are never overwritten. Moved items keep their open editors and clips. Drag files and folders shown inside clipped folders onto a folder to move them there (after a confirmation, which `explorerClips.confirmDragAndDrop` can turn off); clips themselves are still reordered by dragging.
- **Rename.** **Rename...** in the right-click menu (or F2) renames the file or folder itself; **Change Display Name...** only changes how a clip is shown. Open editors and clips follow the new name.
- **Delete.** **Delete...** in the right-click menu (or the Delete key) deletes the files themselves, after a confirmation that says so; **Remove from Clips** only takes an item off the list. Locally the files go to the trash; on a remote machine they are deleted permanently.
- **Upload by drag and drop.** When connected to a remote machine, drop files from your computer onto a folder in Clips to copy them there (onto a file: next to it). An existing name asks whether to overwrite, keep both or skip. Folders are not uploaded this way; use the Explorer tree for them. Each file is read into memory whole (the VS Code API offers no stream), so very large files are better copied another way. Downloading by dragging out is not possible from an extension's view, so use **Download...** in the right-click menu.
- **New files and folders.** Right-click an item in Clips and choose **New File...** or **New Folder...**: it is created inside a folder, or next to a file. `a/b/c.txt` also creates the folders `a` and `b`, and a name ending in `/` makes a folder. Existing names are refused, so nothing is overwritten.
- **Thumbnail grid.** Right-click a folder (in Clips or the Explorer) and choose **Show Thumbnails**. Click a picture to open it beside the grid in VS Code's usual image preview; Ctrl/Cmd+click keeps it open in its own tab. Then Left/Right show the previous or next image, from the grid or from the image itself. Thumbnails are made on the machine the folder is on, so over Remote-SSH only small images cross the network.
- **Light on large repositories.** Only the folders you expand in the view are read and watched.

## Getting started

1. Right-click a folder or file in the Explorer and choose **Add to Clips**.
2. The view first appears at the bottom of the Explorer. Drag its **Clips** header above your folder tree. VS Code remembers the position.

## Good to know

- Clips are saved in `.vscode/clips.json`. Commit it to share them with your team, or add it to `.gitignore` to keep them to yourself.
- In a multi-root workspace each folder has its own `clips.json`, and reordering works within one folder.
- `files.exclude` is respected for patterns based on a name, such as `**/.git` or `**/*.pyc`. Patterns with folders or braces, and `.gitignore`, are not applied.
- Thumbnail grid: PNG and JPEG are shrunk to 512 px and cached (up to about 200 MB, in the extension's storage on the machine the folder is on). Small files, and GIF, WebP, BMP, SVG, ICO and AVIF, are shown as they are. Images over 40 megapixels are not decoded and show an icon; click to open them. Up to 2000 images are listed.
- The extension collects no data and makes no network requests.

## 日本語

よく使うフォルダやファイルを、エクスプローラー内の「クリップ」欄に固定表示する拡張です。いま作業中のものは ☆ を押すと先頭に固定されます。

1. ツリーでフォルダやファイルを右クリックし、「クリップに追加」を選びます。
2. 欄は最初、エクスプローラーの一番下に出ます。見出しの「クリップ」をフォルダツリーの上へドラッグしてください。位置は VS Code が覚えます。

- 欄の中でフォルダを展開し、ファイルを直接開けます。
- 欄の上の並べ替えボタンで、クリップの順（追加した順・ドラッグで並べた順）、名前（A→Z、Z→A）、更新日時（古い順、新しい順）を切り替えられます。クリップ欄の一覧と、その中で開いたフォルダの両方に効きます。作業中の項目は常に先頭、フォルダはファイルより先です。更新日時では、フォルダは中（奥まで）でいちばん新しいファイルの日付で並びます（`node_modules`、`.git`、Python の仮想環境やキャッシュ、`files.exclude` は数えません）。裏で調べるので、少し遅れて順番が決まることがあります。他のプログラムによる変更は、閉じたフォルダの奥でも自動で反映されます。ふつうは約 1 秒、VS Code が知らせてこない変更（何階層も一度に作られたフォルダの中、ネットワークドライブなど）は、クリップ欄を表示している間の定期的な確認で反映されます。設定 `explorerClips.sortFoldersByNewestFile` をオフにすると、フォルダ自体の日付で並べます。ドラッグで並べ替えられるのは「クリップの順」のときだけです。
- SSH などで別のマシンにつないでいるときは、右クリックからダウンロードできます。
- 右クリックの「コピー」「切り取り」「貼り付け」（または Ctrl+C・Ctrl+X・Ctrl+V、Mac は Cmd）で、ファイルやフォルダそのものをクリップ欄のフォルダへコピー・移動できます（ファイルの上に貼るとその隣へ）。同じ名前があれば、上書き・両方残す・スキップを尋ねます。フォルダは上書きしません。移動したものは、開いているエディタとクリップが付いていきます。フォルダの中に見えているファイルやフォルダを、別のフォルダの上へドラッグすると移動します（確認が出ます。設定 `explorerClips.confirmDragAndDrop` で切れます）。クリップそのもののドラッグは今までどおり並べ替え、何もない所へ落とすとクリップに追加です。
- 右クリックの「名前の変更...」（または F2）は、ファイルやフォルダそのものの名前を変えます。「表示名を変更...」はクリップ欄での見え方だけを変えます。開いているエディタとクリップは新しい名前へ付いていきます（保存していない変更も保ちます）。
- 右クリックの「削除...」（または Delete キー、Mac は Cmd+Backspace）は、確認のあとファイルそのものを消します。「クリップから外す」は一覧から外すだけで、ファイルは消しません。手元のフォルダではごみ箱へ移し、SSH などでつないでいるときはサーバーにごみ箱が無いので完全に消します（確認に「元に戻せません」と出ます）。消したもののクリップは一覧から外します。
- SSH などでつないでいるときは、手元の PC のファイルをクリップ欄のフォルダの上へドラッグすると、そのフォルダへアップロードします（ファイルの上に落とすとその隣へ）。同じ名前があれば、上書き・両方残す・スキップを尋ねます。フォルダはここからはアップロードできないので、エクスプローラーのツリーへ落としてください。ファイルはいったん丸ごとメモリに読んでから書くので（VS Code の API の作り）、とても大きなファイルは別の方法で送ってください。上書きしても元の権限とシンボリックリンクは保たれます。拡張の欄から外へドラッグしてダウンロードすることは VS Code の仕組み上できないので、右クリックの「ダウンロード...」を使ってください。
- クリップ欄の項目を右クリックして「新しいファイル...」「新しいフォルダー...」を選ぶと、フォルダならその中に、ファイルならその隣に作ります。`a/b/c.txt` のように書くと途中のフォルダーも作り、`notes/` のように / で終えるとフォルダーを作ります。既にある名前は受け付けないので、上書きはしません。
- フォルダを右クリックして「サムネイル一覧」を選ぶと、画像をグリッドで並べます（クリップ欄とエクスプローラーのどちらからでも）。画像をクリックすると、グリッドの右隣に VS Code のふつうの画像表示で開きます。Ctrl（Mac は Cmd）を押しながらクリックすると、タブとして残ります。開いたあとは ← → で前後の画像に替わります（グリッドでも画像の表示でも）。
- サムネイルはフォルダがあるマシンの上で作るので、SSH でつないでいても、手元へ送るのは小さな画像だけです。PNG と JPEG は長辺 512px に縮めて保存します（約 200 MB まで）。小さなファイルと GIF・WebP・BMP・SVG・ICO・AVIF は元の画像をそのまま表示します。4000 万画素を超える画像は読み込まずにアイコンを出します（クリックすれば開けます）。並べるのは 2000 枚までです。
- 内容は `.vscode/clips.json` に保存されます。チームで共有するならコミットし、自分だけで使うなら `.gitignore` に加えてください。
- データの収集や外部との通信は行いません。

## License

MIT © 株式会社 高知IoPプラス
