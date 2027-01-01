# Changelog

## 0.12.1

- Clips follows changes made by other programs without the refresh button. Sorted by date, a file written deep inside a closed folder now moves that folder within about a second. While Clips is on show it also looks now and then for changes VS Code does not report, such as in folders just made several levels at once or on network drives.
- A folder collapsed and expanded again is brought up to date and watched again; before, it stayed as it was until the refresh button
- Folder watchers are kept over redraws instead of being started anew each time

## 0.12.0

- Sorting by date places a folder by the newest file anywhere inside it, instead of the folder's own date, which does not change when a file is edited. `node_modules`, `.git`, Python environments and caches, and `files.exclude` do not count. It is looked up in the background; on slow disks where this takes over 3 seconds, the dates of the folders inside are used. Turn off `explorerClips.sortFoldersByNewestFile` for the previous behavior.

## 0.11.1

- Windows: uploading over a read-only file works, and the file stays read-only
- Windows: dropped file names that Windows cannot hold (with `:` or `?`, ending in a dot or space, or device names such as `CON`) are skipped instead of being written under another name
- Windows: files are told apart by their full 64-bit file ID, so two files can no longer be taken for the same one when copying or moving
- Tests now pass on Windows

## 0.11.0

- Drag to move: drag files and folders shown inside clipped folders onto a folder in Clips to move them there (onto a file: next to it), after a confirmation like the Explorer's. "Move and Do Not Ask Again" turns it off (`explorerClips.confirmDragAndDrop`). Moving works like Cut and Paste: open editors and clips follow, and nothing is overwritten unsafely. Clips themselves are still reordered by dragging, and dropping onto empty space still adds a clip. Items dragged from another window are not moved.
- Tree item ids now start with the machine's name (expanded folders may collapse once after updating)
- Items held by Copy or Cut follow when they are renamed or moved by dragging

## 0.10.0

- Copy, Cut and Paste in the right-click menu of Clips items, and Ctrl+C / Ctrl+X / Ctrl+V (Cmd on macOS): copy or move files and folders themselves into a folder in Clips (onto a file: next to it). A copy in the same folder gets a free name such as `a (1).txt`. A name that already exists asks whether to overwrite, keep both or skip; folders are never overwritten. Moving keeps open editors and clips with the items, like Rename. A folder cannot go inside itself, and opened workspace folders cannot be moved.

## 0.9.0

- Rename... in the right-click menu of Clips items, and F2: renames the file or folder itself (Change Display Name still changes only how a clip is shown). Open editors follow with their unsaved changes, and clips at or under the old path follow, keeping their display names and the current mark. Opened workspace folders cannot be renamed.

## 0.8.0

- Delete... in the right-click menu of Clips items, and the Delete key (Cmd+Backspace on macOS): deletes the files themselves after a confirmation, for one item or a selection. Locally they go to the trash; on a remote machine, which has no trash, they are deleted permanently and the confirmation says so. Clips that pointed at what was deleted are taken off the list. Opened workspace folders cannot be deleted.

## 0.7.0

- Upload by drag and drop: in a remote window (SSH, WSL, containers), drop files from your computer onto a folder in Clips to copy them there. Dropped on a file, they go next to it. A name that already exists asks whether to overwrite, keep both or skip. Folders cannot be uploaded this way.
- Files dropped from your computer in a remote window are no longer added as clips that do not exist on the remote machine

## 0.6.0

- Sort... at the top of Clips: clip order (as added or dragged), name A to Z or Z to A, date modified oldest or newest first. It applies to the list and to the folders opened in it. The current item stays on top, and folders come before files. The choice is kept in the `explorerClips.sort` setting and shown next to the view title.
- In a sorted view, dragging does not reorder; it offers to switch to clip order
- New File...: a name ending in `/` makes a folder, as in the Explorer

## 0.5.0

- New File... and New Folder... in the right-click menu of Clips items: inside a folder, or next to a file. Names like `a/b/c.txt` also create the folders on the way. New files open in the editor; new folders are selected in Clips.

## 0.4.1

- Left/Right show the previous or next image of the thumbnail grid, both in VS Code's image preview and in the grid. The keys apply only to images opened from a grid.
- The image currently shown is highlighted in the grid

## 0.4.0

- Show Thumbnails: right-click a folder in Clips or the Explorer to see its images in a grid, optionally with subfolders. Click to open one beside the grid.
- Thumbnails are made on the machine the folder is on, in worker threads, and cached, so they are quick over Remote-SSH too

## 0.3.0

- Download... in the right-click menu, when connected to a remote machine (SSH, WSL, containers) or in the browser

## 0.2.0

First public version.

- Clips view inside the Explorer, with folders that expand in place
- One "current" item, always on top
- Multi-root workspaces
- English and Japanese
