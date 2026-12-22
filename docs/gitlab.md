# GitLab

When a project is connected to its code on GitLab, its tasks follow each push and merge request by themselves, and a
task that names the branches its work is on shows their last push and merge request. GitLab calls Nocheh; Nocheh never
calls GitLab, reads no code and holds no GitLab token
([ADR-0400](adr/0400-a-task-shows-its-branches-from-gitlab.md),
[ADR-0458](adr/0458-a-push-or-a-pull-request-is-read-with-each-groups-chat.md)).

```
 GitLab projects ──► <mini app address>/hooks/gitlab/<project id> ──► Nocheh ──► the project's task list
     push, merge request            (address + secret)                      └──► the task's Branches
```

## Connect a project

You need the mini app's public address saved first ([Telegram › Mini app](telegram.md#mini-app)).

1. In the dashboard open **Memory › Projects**, pick the project, and on **GitLab for this project** press
   **Turn on**. The card shows a webhook address and a secret. Copy the secret now: it is shown once.
2. On GitLab open the project, then **Settings › Webhooks › Add new webhook**.
3. Paste the address as the **URL** and the secret as the **Secret token**.
4. Tick **Push events** and **Merge request events**, keep SSL verification on, and press **Add webhook**.
5. Press **Test › Push events**. The card then says when the call came in.

Is the project's code in more than one GitLab project, such as an app and its library? Do steps 2 to 5 in each one, with
the same address and secret. The card names each GitLab project that called. It works the same with gitlab.com and with
a GitLab you host yourself, as long as it can reach the mini app's address.

## Tasks follow the code

With **Update tasks from group messages** on in **Settings › Tasks**, Nocheh reads each push, and each merge request that
is opened, made a draft or ready, approved, merged or closed, with the chat of the project's groups. It decides what the
news changes in the task list, if anything: a stage, who a task waits on, its notes, or a new task. It makes only the
changes it is sure of and sends no message.

- It sees the repository's name, the branch, who did it and the first line of each commit message; never code, file
  names, descriptions or comments. Write commit messages and branch names that say what the work is.
- What a push or a merge means is not fixed. Nocheh judges it from the chat, the task and how the team works. If it reads
  one wrong, say how the team works in **How this project works** on the project's page in **Memory › Projects**, or, for
  what holds in one group only, in **How this group works** on the group's page in **Chats**.
- Pushes close together are read as one, about 4 minutes after the last. Each of the project's groups reads them with its
  own chat.
- The task's **History** says which push or merge request moved it, with a link, a reason and **Undo**.

The same happens with the pull requests of the project's repositories on GitHub, once each is linked to the project in
**Connections › GitHub app** and the app may read them.

## On a task

A task's **Branches** block lists the branches it names, each with its merge request (number, state and title, with
a link) and its last push (who, how many commits, and the head commit's first line). Branches pushed lately that no
task names yet are one tap away; any other branch name can be typed. You change a task's branches in the dashboard,
on your phone and, for members who may change tasks, in the members' app. Each change is in the task's History and
can be undone.

## Tell the group

The card has two switches, both off until you turn one on:

- **Tell the group about merge requests**: when a merge request of a branch is opened, merged or closed, Nocheh posts
  one short message in the group or topic of the task that names the branch.
- **Tell the group about pushes**: the same for each push.

```
🔀 !42 opened · Seed tray labels            ⬆️ feature/seed-labels · Mira Chen
feature/seed-labels · Mira Chen             Print the tray labels in two columns (+2)
📌 Fit the greenhouse door sensor           📌 Fit the greenhouse door sensor
https://gitlab.example/shop/site/-/merge_requests/42
```

A branch no task names, and a task in no group, tell nobody. To change the words "opened", "merged" and "closed",
edit **Task tracker words in a group** in **Settings › Instructions**
([ADR-0401](adr/0401-a-tasks-group-hears-about-its-branches.md)).

## What to know

- A call made while Nocheh is off or cannot be reached is lost: GitLab does not send it again. The branch shows its
  earlier state, and the push moves no task, until the next push or merge request change.
- After several failed calls GitLab turns a webhook off. Press **Test** on GitLab's Webhooks page to turn it on again.
- **New secret** replaces the secret; paste the new one into each webhook on GitLab. **Disconnect** forgets the secret and what
  GitLab said. Tasks keep the branch names.
- A notice is sent once. If Telegram cannot be reached for a few minutes, or refuses it, it is dropped.
