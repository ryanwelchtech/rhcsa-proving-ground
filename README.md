# RHCSA Proving Ground

Hands-on practice for the Red Hat Certified System Administrator exam (EX200, RHEL 10). Six graded mock exams, a fourteen-module learning path with 166 hands-on drills, and a command-flag reference, in one static page.

You can run the labs in either of two ways:

- **In the browser.** Two simulated RHEL 10 nodes run inside the page, so there is nothing to download or install. Each exam is staged for you, and **Reboot and grade** reboots both nodes and checks your work. This mode works on a locked-down work laptop.
- **On your own VMs.** Build two RHEL 10 VMs from the Lab setup guide. Each exam has a prep script that stages it and a grading script that scores it out of 300 after a reboot.

![Browser lab demo](docs/demo.gif)

## The browser lab

The browser lab is a RHEL 10 simulator written in plain JavaScript. It has no server side and makes no network calls.

| Area | What it covers |
|---|---|
| Shell | A bash-compatible interpreter: pipes, redirection, here-docs, variables, functions, loops, `[[ ]]`, arithmetic and globbing. History expansion (`!!`, `!$`, `!n`, `!str`, `^old^new`, `:h`/`:t`/`:s` modifiers) and readline keys (Ctrl-R search, Ctrl-A/E/U/K/W/Y, Alt-B/F/D, Esc-.) |
| Tab completion | Files and directories, `$VARS` and `~user`, plus arguments for `systemctl`, `firewall-cmd`, `nmcli`, `dnf`, `semanage`, `setsebool`, `tuned-adm`, `journalctl`, user and group commands and `man` |
| Editors | vim with normal, insert, replace, visual, visual line and visual block modes; counts, registers, operators, text objects, `.` repeat, undo/redo, marks, search, `:s`, `:g`, ranges, `:set nu`/`rnu`/`et`/`ts`/`sw`, `:sort` and `:normal`. nano is also available |
| Pager | `man`, `less` and `more` open in a less-style pager (space, b, j/k, g/G, `/search`, n/N, q). Long `systemctl` and `journalctl` output is paged as on a real terminal. Man pages list the flags from the Command flags tab |
| Files | A POSIX file system with modes, ACLs, SELinux contexts, links, `find`, `grep`, `sed`, `awk`, `tar` and more |
| Users | `useradd`, `usermod`, `chage`, `passwd`, `sudo`, `su`, password hashing and `/etc/login.defs` |
| Services | systemd units, targets, timers, `journalctl`, cron and at, tuned, chrony |
| Storage | Partitions, LVM (PV, VG and LV, including resize), XFS and ext4, swap, fstab, autofs and NFS |
| Software | `.repo` files, `dnf` install, remove, update, history and groups, `dnf download`, local and URL `.rpm` installs with `dnf` or `rpm -ivh`/`-Uvh`/`-e`, `rpm -qip`/`-qlp` on package files, and Flatpak remotes and apps |
| Network | NetworkManager keyfiles and `nmcli`, `ip`, `ss`, firewalld, SSH with keys and host keys, `rsync`, `dig`, `host`, `nslookup`, `tracepath`, the net-tools commands (`ifconfig`, `netstat`, `route`), httpd, a `dnf` repository and Flatpak |
| Boot | A GRUB menu with entry editing, `rd.break`, emergency mode, SELinux relabel and `grubby` |

Each module has 10 to 16 drills (169 in all), roughly one for every command it lists. Every drill can be run in a **practice terminal** that opens at the bottom of the page, with a **Run in terminal** button that types the solution at the shell prompt. The same terminal is available on the Command flags page, so you can try each flag as you read it. Pasted lines never answer a password or yes/no prompt; they wait until you have typed the answer.

The **Review** tab shows what to work on next. It ranks the ten EX200 objective groups using your graded exam tasks, the drills you have marked done, and the solutions you opened. It also lists the exam tasks you missed. Browser lab grades are recorded automatically; on your own VMs, paste the grading script's output on the exam page.

Typing a Windows or Ubuntu habit such as `ipconfig`, `cls` or `apt` prints the RHEL command to use instead.

Grading reuses the same check script as the VM grader. The lab saves its state in the browser (IndexedDB), so you can close the tab and continue later.

## Develop

```bash
npm run build   # concatenates src/ into index.html
npm test        # stages, solves and grades all six exams in the simulator
```

`src/*.html` holds the page, the modules, the exams and the script templates. `src/sim/*.js` holds the simulator; `90-ui.js` is the terminal, the vi and nano editors and the lab controller.

The test harness boots both nodes, runs each exam's prep, checks that every task fails before any work, applies the reference solutions, reboots and checks that every task passes.

## Deploy

The site is static. Vercel serves `index.html` from the repository root, and a push to `main` deploys it.

## Disclaimer

This is an independent study project. It is not affiliated with or endorsed by Red Hat. The tasks are original practice written from the published objectives, not recalled exam content.
