# Working together (SharePoint or OneDrive)

This project lives in a Microsoft 365 library, not in a git repo. Don't build a separate system for versions or claims. Use what the library already has, and ask the library's owner to turn these on:

- **Version history**, with major and minor (draft) versions.
- **Require check-out** before editing.
- **Content approval**, if finished versions should be reviewed before others see them.

## The four rules

1. **Check out before you edit.** A checked-out file can't be edited by anyone else, and your changes stay hidden until you check it in. If a file is checked out by someone else, leave it and tell the owner.
2. **Work in drafts.** Save your work as minor versions (drafts). Don't publish a major version of work that is still in progress.
3. **Check in with a comment** that says what changed and why. Publish a major version only when the work is ready. With content approval on, the new version stays pending until an approver accepts it.
4. **Leave a handover.** Update docs/ROADMAP.md with what is done and what is left. A decision the owner made goes in a decision record in docs/decisions/.

## Also

- Version history is the undo. Restore an earlier version instead of keeping copies named "final" or "v2".
- Agents reach these features through the Microsoft Graph API (`checkout`, `checkin`, `versions`) or a Microsoft 365 connector. An agent without either can't check files out, so it should not edit shared files here.
- Never keep a git working folder inside a synced folder. Syncing corrupts git's own files.

## This project

- Owners: <names>
- Library: <link>
- Approvers: <names, or "content approval is off">
