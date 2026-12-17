# GitLab

A task can name the branches its work is on. When a project is connected to its GitLab project, each task shows the
last push and the merge request of its branches. GitLab calls Nocheh on each push and merge request; Nocheh never
calls GitLab, reads no code and holds no GitLab token
([ADR-0400](adr/0400-a-task-shows-its-branches-from-gitlab.md)).

```
 GitLab project ──► <mini app address>/hooks/gitlab/<project id> ──► Nocheh ──► the task's Branches
     push, merge request            (address + secret)
```

## Connect a project

You need the mini app's public address saved first ([Telegram › Mini app](telegram.md#mini-app)).

1. In the dashboard open **Memory › Projects**, pick the project, and on **GitLab for this project** press
   **Turn on**. The card shows a webhook address and a secret. Copy the secret now: it is shown once.
2. On GitLab open the project, then **Settings › Webhooks › Add new webhook**.
3. Paste the address as the **URL** and the secret as the **Secret token**.
4. Tick **Push events** and **Merge request events**, keep SSL verification on, and press **Add webhook**.
5. Press **Test › Push events**. The card then says when the call came in.

One Nocheh project connects to one GitLab project. It works the same with gitlab.com and with a GitLab you host
yourself, as long as it can reach the mini app's address.

## On a task

A task's **Branches** block lists the branches it names, each with its merge request (number, state and title, with
a link) and its last push (who, how many commits, and the head commit's first line). Branches pushed lately that no
task names yet are one tap away; any other branch name can be typed. You change a task's branches in the dashboard,
on your phone and, for members who may change tasks, in the members' app. Each change is in the task's History and
can be undone.

## What to know

- A call made while Nocheh is off or cannot be reached is lost: GitLab does not send it again. The branch shows its
  earlier state until the next push or merge request change.
- After several failed calls GitLab turns a webhook off. Press **Test** on GitLab's Webhooks page to turn it on again.
- **New secret** replaces the secret; paste the new one into GitLab. **Disconnect** forgets the secret and what
  GitLab said. Tasks keep the branch names.
- Nocheh sends no message to a group about a push or a merge request.
