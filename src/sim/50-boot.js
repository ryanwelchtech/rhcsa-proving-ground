// ===================================================================
// Base image, boot, rd.break, consoles, prep runner and grader
// ===================================================================
const KVER = '6.12.0-55.9.1.el10_0.x86_64';
const OSNAME = 'Red Hat Enterprise Linux 10.0 (Coughlan)';
const BASE_PKGS = ['bash', 'coreutils', 'util-linux', 'grep', 'sed', 'gawk', 'findutils', 'diffutils', 'tar', 'gzip', 'xz', 'file', 'which', 'procps-ng', 'psmisc', 'shadow-utils', 'passwd', 'sudo', 'systemd', 'openssh-clients', 'openssh-server', 'NetworkManager', 'NetworkManager-tui', 'iproute', 'iputils', 'hostname', 'curl', 'firewalld', 'dnf', 'rpm', 'lvm2', 'parted', 'xfsprogs', 'e2fsprogs', 'chrony', 'tuned', 'cronie', 'at', 'rsyslog', 'logrotate', 'audit', 'policycoreutils', 'libselinux-utils', 'vim-minimal', 'vim-enhanced', 'nano', 'less', 'man-db', 'bc', 'openssl', 'plocate', 'grubby', 'grub2-tools', 'kernel', 'dracut', 'kmod', 'python3', 'selinux-policy-targeted', 'redhat-release', 'setup', 'dbus-broker', 'ncurses', 'rsync', 'lsof', 'tmux', 'tree', 'attr', 'bind-utils', 'wget', 'zip', 'unzip', 'bzip2', 'gdisk', 'cockpit', 'acl', 'dosfstools', 'rpcbind'];
const EXTRA_BINS = { '/usr/bin': ['vi', 'vim', 'view', 'nano', 'timeout', 'tail', 'chroot', 'killall', 'pidof', 'nmtui', 'file', 'xargs', 'getent', 'wall', 'ldd', 'strings', 'watch', 'gpg', 'lsattr', 'chattr', 'fc-list', 'lsinitrd', 'systemd-analyze', 'loginctl', 'awk', 'pgrep', 'pkill', 'nproc'], '/usr/sbin': ['ip', 'ss', 'grub2-mkconfig', 'grubby', 'restorecon', 'fixfiles', 'useradd', 'usermod', 'userdel', 'groupadd', 'groupdel', 'groupmod', 'sestatus', 'getenforce', 'setenforce', 'getsebool', 'setsebool', 'blkid', 'mkswap', 'swapon', 'swapoff', 'wipefs', 'fdisk', 'mkfs', 'fsck', 'lsmod', 'modprobe', 'sysctl', 'ausearch', 'xfs_info'] };
const SHARED_CONF = ['/usr/share/dbus-1/session.conf', '/usr/share/dbus-1/system.conf', '/usr/share/X11/xorg.conf.d/40-libinput.conf', '/usr/share/doc/chrony/examples/chrony.conf', '/usr/share/factory/etc/nsswitch.conf', '/usr/share/crypto-policies/back-ends/DEFAULT/bind.conf', '/usr/share/vim/vimfiles/template.conf', '/usr/share/tuned/profiles/balanced/tuned.conf', '/usr/share/tuned/profiles/virtual-guest/tuned.conf', '/usr/share/tuned/profiles/powersave/tuned.conf', '/usr/share/polkit-1/actions/README.conf', '/usr/share/libalpm/sample.conf'];
const TARGETS = {
  'default.target': null,
  'multi-user.target': '[Unit]\nDescription=Multi-User System\nDocumentation=man:systemd.special(7)\nRequires=basic.target\nConflicts=rescue.service rescue.target\nAfter=basic.target rescue.service rescue.target\nAllowIsolate=yes\n',
  'graphical.target': '[Unit]\nDescription=Graphical Interface\nDocumentation=man:systemd.special(7)\nRequires=multi-user.target\nWants=display-manager.service\nConflicts=rescue.service rescue.target\nAfter=multi-user.target rescue.service rescue.target display-manager.service\nAllowIsolate=yes\n',
  'rescue.target': '[Unit]\nDescription=Rescue Mode\nDocumentation=man:systemd.special(7)\nRequires=sysinit.target rescue.service\nAfter=sysinit.target rescue.service\nAllowIsolate=yes\n',
  'emergency.target': '[Unit]\nDescription=Emergency Mode\nDocumentation=man:systemd.special(7)\nRequires=emergency.service\nAfter=emergency.service\nAllowIsolate=yes\n',
  'basic.target': '[Unit]\nDescription=Basic System\nDocumentation=man:systemd.special(7)\nRequires=sysinit.target\nWants=sockets.target timers.target paths.target slices.target\nAfter=sysinit.target sockets.target paths.target slices.target tmp.mount\n',
  'sysinit.target': '[Unit]\nDescription=System Initialization\nDocumentation=man:systemd.special(7)\nWants=local-fs.target swap.target\nAfter=local-fs.target swap.target emergency.service emergency.target\n',
  'timers.target': '[Unit]\nDescription=Timer Units\nDocumentation=man:systemd.special(7)\nDefaultDependencies=no\nConflicts=shutdown.target\nBefore=shutdown.target\n',
  'sockets.target': '[Unit]\nDescription=Socket Units\nDocumentation=man:systemd.special(7)\n',
  'network.target': '[Unit]\nDescription=Network\nDocumentation=man:systemd.special(7)\nAfter=network-pre.target\nRefuseManualStart=yes\n',
  'network-online.target': '[Unit]\nDescription=Network is Online\nDocumentation=man:systemd.special(7)\nAfter=network.target\n',
  'remote-fs.target': '[Unit]\nDescription=Remote File Systems\nDocumentation=man:systemd.special(7)\nAfter=remote-fs-pre.target\n\n[Install]\nWantedBy=multi-user.target\n',
  'local-fs.target': '[Unit]\nDescription=Local File Systems\nDocumentation=man:systemd.special(7)\nDefaultDependencies=no\n',
  'swap.target': '[Unit]\nDescription=Swaps\nDocumentation=man:systemd.special(7)\n',
  'getty.target': '[Unit]\nDescription=Login Prompts\nDocumentation=man:systemd.special(7)\n',
  'time-sync.target': '[Unit]\nDescription=System Time Synchronized\nDocumentation=man:systemd.special(7)\n',
  'shutdown.target': '[Unit]\nDescription=System Shutdown\nDocumentation=man:systemd.special(7)\nDefaultDependencies=no\nRefuseManualStart=yes\n',
  'reboot.target': '[Unit]\nDescription=System Reboot\nDocumentation=man:systemd.special(7)\nDefaultDependencies=no\nAllowIsolate=yes\n',
  'poweroff.target': '[Unit]\nDescription=System Power Off\nDocumentation=man:systemd.special(7)\nDefaultDependencies=no\nAllowIsolate=yes\n',
  'systemd-journald.service': '[Unit]\nDescription=Journal Service\nDocumentation=man:systemd-journald.service(8) man:journald.conf(5)\nDefaultDependencies=no\n\n[Service]\nType=notify\nExecStart=/usr/lib/systemd/systemd-journald\nRestart=always\n',
  'systemd-logind.service': '[Unit]\nDescription=User Login Management\nDocumentation=man:sd-login(3)\n\n[Service]\nType=notify\nExecStart=/usr/lib/systemd/systemd-logind\nRestart=always\n',
  'dbus-broker.service': '[Unit]\nDescription=D-Bus System Message Bus\nDocumentation=man:dbus-broker-launch(1)\n\n[Service]\nType=notify\nExecStart=/usr/bin/dbus-broker-launch --scope system --audit\n\n[Install]\nAlias=dbus.service\n',
  'dnf-makecache.service': '[Unit]\nDescription=dnf makecache\nConditionPathExists=!/run/ostree-booted\nWants=network-online.target\n\n[Service]\nType=oneshot\nNice=19\nIOSchedulingClass=2\nIOSchedulingPriority=7\nExecStart=/usr/bin/true\n',
  'dnf-makecache.timer': '[Unit]\nDescription=dnf makecache --timer\nConditionKernelCommandLine=!rd.live.image\nConditionPathExists=!/run/ostree-booted\nWants=network-online.target\n\n[Timer]\nOnBootSec=10min\nOnUnitInactiveSec=1h\nRandomizedDelaySec=60m\nUnit=dnf-makecache.service\n\n[Install]\nWantedBy=timers.target\n',
  'logrotate.service': '[Unit]\nDescription=Rotate log files\nDocumentation=man:logrotate(8) man:logrotate.conf(5)\n\n[Service]\nType=oneshot\nExecStart=/usr/bin/true\n',
  'logrotate.timer': '[Unit]\nDescription=Daily rotation of log files\nDocumentation=man:logrotate(8) man:logrotate.conf(5)\n\n[Timer]\nOnCalendar=daily\nAccuracySec=1h\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n',
  'fstrim.service': '[Unit]\nDescription=Discard unused blocks on filesystems from /etc/fstab\nDocumentation=man:fstrim(8)\n\n[Service]\nType=oneshot\nExecStart=/usr/bin/true\n',
  'fstrim.timer': '[Unit]\nDescription=Discard unused filesystem blocks once a week\nDocumentation=man:fstrim\n\n[Timer]\nOnCalendar=weekly\nAccuracySec=1h\nPersistent=true\nRandomizedDelaySec=100min\n\n[Install]\nWantedBy=timers.target\n',
  'systemd-tmpfiles-clean.service': '[Unit]\nDescription=Cleanup of Temporary Directories\nDocumentation=man:tmpfiles.d(5) man:systemd-tmpfiles(8)\n\n[Service]\nType=oneshot\nExecStart=/usr/bin/true\n',
  'systemd-tmpfiles-clean.timer': '[Unit]\nDescription=Daily Cleanup of Temporary Directories\nDocumentation=man:tmpfiles.d(5) man:systemd-tmpfiles(8)\n\n[Timer]\nOnBootSec=15min\nOnUnitActiveSec=1d\n',
  'plocate-updatedb.service': '[Unit]\nDescription=Update the plocate database\n\n[Service]\nType=oneshot\nExecStart=/usr/sbin/updatedb\n',
  'plocate-updatedb.timer': '[Unit]\nDescription=Update the plocate database daily\n\n[Timer]\nOnCalendar=daily\nRandomizedDelaySec=12h\nAccuracySec=20min\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n',
  'rescue.service': '[Unit]\nDescription=Rescue Shell\nDocumentation=man:sulogin(8)\nDefaultDependencies=no\n\n[Service]\nType=idle\nExecStart=-/usr/lib/systemd/systemd-sulogin-shell rescue\n',
  'emergency.service': '[Unit]\nDescription=Emergency Shell\nDocumentation=man:sulogin(8)\nDefaultDependencies=no\n\n[Service]\nType=idle\nExecStart=-/usr/lib/systemd/systemd-sulogin-shell emergency\n',
  'tmp.mount': '[Unit]\nDescription=Temporary Directory /tmp\nDocumentation=https://systemd.io/TEMPORARY_DIRECTORIES\nConditionPathIsSymbolicLink=!/tmp\nDefaultDependencies=no\n\n[Mount]\nWhat=tmpfs\nWhere=/tmp\nType=tmpfs\nOptions=mode=1777,strictatime,nosuid,nodev,size=50%%,nr_inodes=1m\n',
  'getty@.service': '[Unit]\nDescription=Getty on %I\nDocumentation=man:agetty(8) man:systemd-getty-generator(8)\n\n[Service]\nExecStart=-/sbin/agetty -o \'-- \\\\u\' --noreset --noclear - ${TERM}\nType=idle\n\n[Install]\nWantedBy=getty.target\n',
};
const ENABLED = { 'multi-user.target': ['sshd.service', 'firewalld.service', 'chronyd.service', 'NetworkManager.service', 'crond.service', 'auditd.service', 'rsyslog.service', 'tuned.service', 'atd.service', 'remote-fs.target'], 'timers.target': ['dnf-makecache.timer', 'logrotate.timer', 'fstrim.timer', 'plocate-updatedb.timer'], 'sockets.target': ['cockpit.socket'] };
const STATIC = ['systemd-journald.service', 'systemd-logind.service', 'dbus-broker.service', 'systemd-tmpfiles-clean.timer'];

const FILES = {
  '/etc/os-release': `NAME="Red Hat Enterprise Linux"\nVERSION="10.0 (Coughlan)"\nID="rhel"\nID_LIKE="centos fedora"\nVERSION_ID="10.0"\nPLATFORM_ID="platform:el10"\nPRETTY_NAME="${OSNAME}"\nANSI_COLOR="0;31"\nLOGO="fedora-logo-icon"\nCPE_NAME="cpe:/o:redhat:enterprise_linux:10.0"\nHOME_URL="https://www.redhat.com/"\nDOCUMENTATION_URL="https://access.redhat.com/documentation/en-us/red_hat_enterprise_linux/10"\nBUG_REPORT_URL="https://issues.redhat.com/"\n`,
  '/etc/redhat-release': `${OSNAME}\n`,
  '/etc/issue': '\\S\nKernel \\r on \\m\n\n',
  '/etc/motd': '',
  '/etc/shells': '/bin/sh\n/bin/bash\n/usr/bin/sh\n/usr/bin/bash\n',
  '/etc/environment': '',
  '/etc/machine-id': '',
  '/etc/subuid': 'student:524288:65536\n', '/etc/subgid': 'student:524288:65536\n',
  '/etc/login.defs': `#
# Please note that the parameters in this configuration file control the
# behavior of the tools from the shadow-utils component. None of these
# tools uses the PAM mechanism, and the utilities that use PAM (such as the
# passwd command) should therefore be configured elsewhere. Refer to
# /etc/pam.d/system-auth for more information.
#

# Directory where mailboxes reside, _or_ name of file, relative to the
# home directory. If you _do_ define both, MAIL_DIR takes precedence.
#
MAIL_DIR	/var/spool/mail

# Password aging controls:
#
#	PASS_MAX_DAYS	Maximum number of days a password may be used.
#	PASS_MIN_DAYS	Minimum number of days allowed between password changes.
#	PASS_WARN_AGE	Number of days warning given before a password expires.
#
PASS_MAX_DAYS	99999
PASS_MIN_DAYS	0
PASS_WARN_AGE	7

# Min/max values for automatic uid selection in useradd(8)
#
UID_MIN                  1000
UID_MAX                 60000
# System accounts
SYS_UID_MIN               201
SYS_UID_MAX               999

# Min/max values for automatic gid selection in groupadd(8)
#
GID_MIN                  1000
GID_MAX                 60000
# System accounts
SYS_GID_MIN               201
SYS_GID_MAX               999

# If useradd(8) should create home directories for users by default (non
# system users only).
# This option is overridden with the -M or -m flags on the useradd(8)
# command-line.
#
CREATE_HOME     yes

# Default initial "umask" value used by login(1) on non-PAM enabled systems.
# Default "umask" value for pam_umask(8) on PAM enabled systems.
# UMASK is also used by useradd(8) and newusers(8) to set the mode for new
# home directories if HOME_MODE is not set.
# 022 is the default value, but 027, or even 077, could be considered
# for increased privacy. There is no One True Answer here: each sysadmin
# must make up their mind.
UMASK           022

# HOME_MODE is used by useradd(8) and newusers(8) to set the mode for new
# home directories.
# If HOME_MODE is not set, the value of UMASK is used to create the mode.
HOME_MODE       0700

# This enables userdel to remove user groups if no members exist.
#
USERGROUPS_ENAB yes

# Use SHA512 to encrypt password.
ENCRYPT_METHOD YESCRYPT
`,
  '/etc/profile': `# /etc/profile

# System wide environment and startup programs, for login setup
# Functions and aliases go in /etc/bashrc

# It's NOT a good idea to change this file unless you know what you
# are doing. It's much better to create a custom.sh shell script in
# /etc/profile.d/ to make custom changes to your environment, as this
# will prevent the need for merging in future updates.

if [ -x /usr/bin/id ]; then
    if [ -z "$EUID" ]; then
        EUID=\`id -u\`
        UID=\`id -ru\`
    fi
    USER="\`id -un\`"
    LOGNAME=$USER
    MAIL="/var/spool/mail/$USER"
fi

HOSTNAME=$(/usr/bin/hostname 2>/dev/null)
HISTSIZE=1000
export PATH USER LOGNAME MAIL HOSTNAME HISTSIZE

umask 022

for i in /etc/profile.d/*.sh ; do
    if [ -r "$i" ]; then
        . "$i" >/dev/null
    fi
done
unset i
`,
  '/etc/bashrc': `# /etc/bashrc

# System wide functions and aliases
# Environment stuff goes in /etc/profile

# It's NOT a good idea to change this file unless you know what you
# are doing. It's much better to create a custom.sh shell script in
# /etc/profile.d/ to make custom changes to your environment, as this
# will prevent the need for merging in future updates.

if [ "$PS1" ]; then
  PS1="[\\u@\\h \\W]\\\\$ "
fi
alias ls='ls --color=auto'
alias ll='ls -l --color=auto'
alias l.='ls -d .* --color=auto'
alias grep='grep --color=auto'
alias egrep='grep -E --color=auto'
alias fgrep='grep -F --color=auto'
alias which='(alias; declare -f) | /usr/bin/which --tty-only --read-alias --read-functions --show-tilde --show-dot'
`,
  '/etc/profile.d/lang.sh': '# /etc/profile.d/lang.sh - exports environment variables, and provides fallback\n#                        for CJK languages that can\'t be displayed in console.\nLANG=${LANG:-C.UTF-8}\nexport LANG\n',
  '/etc/skel/.bash_logout': '# ~/.bash_logout\n',
  '/etc/skel/.bash_profile': '# .bash_profile\n\n# Get the aliases and functions\nif [ -f ~/.bashrc ]; then\n\t. ~/.bashrc\nfi\n\n# User specific environment and startup programs\n',
  '/etc/skel/.bashrc': '# .bashrc\n\n# Source global definitions\nif [ -f /etc/bashrc ]; then\n    . /etc/bashrc\nfi\n\n# User specific environment\nif ! [[ "$PATH" =~ "$HOME/.local/bin:$HOME/bin:" ]]; then\n    PATH="$HOME/.local/bin:$HOME/bin:$PATH"\nfi\nexport PATH\n\n# Uncomment the following line if you don\'t like systemctl\'s auto-paging feature:\n# export SYSTEMD_PAGER=\n\n# User specific aliases and functions\n',
  '/root/.bash_profile': '# .bash_profile\n\n# Get the aliases and functions\nif [ -f ~/.bashrc ]; then\n\t. ~/.bashrc\nfi\n\n# User specific environment and startup programs\n',
  '/root/.bashrc': '# .bashrc\n\n# User specific aliases and functions\n\nalias rm=\'rm -i\'\nalias cp=\'cp -i\'\nalias mv=\'mv -i\'\n\n# Source global definitions\nif [ -f /etc/bashrc ]; then\n\t. /etc/bashrc\nfi\n',
  '/root/.bash_logout': '# ~/.bash_logout\n',
  '/root/anaconda-ks.cfg': '# Generated by Anaconda 40.22.3\n# Generated by pykickstart v3.52\n#version=RHEL10\n# Use graphical install\ngraphical\n\n%addon com_redhat_kdump --enable --reserve-mb=\'auto\'\n\n%end\n\n# Keyboard layouts\nkeyboard --xlayouts=\'us\'\n# System language\nlang en_US.UTF-8\n\n%packages\n@^minimal-environment\n\n%end\n\n# Run the Setup Agent on first boot\nfirstboot --enable\n\n# Generated using Blivet version 3.10.0\nignoredisk --only-use=vda\nautopart\n# Partition clearing information\nclearpart --none --initlabel\n\ntimezone Etc/UTC --utc\n\n# Root password\nrootpw --iscrypted --allow-ssh $y$j9T$hidden$hidden\nuser --groups=wheel --name=student --password=$y$j9T$hidden$hidden --iscrypted --gecos="student"\n',
  '/etc/sudoers': `## Sudoers allows particular users to run various commands as
## the root user, without needing the root password.
##
## Examples are provided at the bottom of the file for collections
## of related commands, which can then be delegated out to particular
## users or groups.
##
## This file must be edited with the 'visudo' command.

Defaults   !visiblepw

Defaults    always_set_home
Defaults    match_group_by_gid

Defaults    always_query_group_plugin

Defaults    env_reset
Defaults    env_keep =  "COLORS DISPLAY HOSTNAME HISTSIZE KDEDIR LS_COLORS"
Defaults    env_keep += "MAIL QTDIR USERNAME LANG LC_ADDRESS LC_CTYPE"

Defaults    secure_path = /sbin:/bin:/usr/sbin:/usr/bin

## Next comes the main part: which users can run what software on
## which machines (the sudoers file can be shared between multiple
## systems).
## Syntax:
##
## 	user	MACHINE=COMMANDS
##
## The COMMANDS section may have other options added to it.
##
## Allow root to run any commands anywhere
root	ALL=(ALL) 	ALL

## Allows people in group wheel to run all commands
%wheel	ALL=(ALL)	ALL

## Same thing without a password
# %wheel	ALL=(ALL)	NOPASSWD: ALL

## Read drop-in files from /etc/sudoers.d (the # here does not mean a comment)
#includedir /etc/sudoers.d
`,
  '/etc/ssh/sshd_config': `#	$OpenBSD: sshd_config,v 1.104 2021/07/02 05:11:21 dtucker Exp $

# This is the sshd server system-wide configuration file.  See
# sshd_config(5) for more information.

# The strategy used for options in the default sshd_config shipped with
# OpenSSH is to specify options with their default value where
# possible, but leave them commented.  Uncommented options override the
# default value.

# To modify the system-wide sshd configuration, create a  *.conf  file under
#  /etc/ssh/sshd_config.d/  which will be automatically included below
Include /etc/ssh/sshd_config.d/*.conf

# If you want to change the port on a SELinux system, you have to tell
# SELinux about this change.
# semanage port -a -t ssh_port_t -p tcp #PORTNUMBER
#
#Port 22
#AddressFamily any
#ListenAddress 0.0.0.0
#ListenAddress ::

#HostKey /etc/ssh/ssh_host_rsa_key
#HostKey /etc/ssh/ssh_host_ecdsa_key
#HostKey /etc/ssh/ssh_host_ed25519_key

# Logging
#SyslogFacility AUTH
#LogLevel INFO

# Authentication:

#LoginGraceTime 2m
#PermitRootLogin prohibit-password
#StrictModes yes
#MaxAuthTries 6
#MaxSessions 10

#PubkeyAuthentication yes

# The default is to check both .ssh/authorized_keys and .ssh/authorized_keys2
# but this is overridden so installations will only check .ssh/authorized_keys
AuthorizedKeysFile	.ssh/authorized_keys

# To disable tunneled clear text passwords, change to "no" here!
#PasswordAuthentication yes
#PermitEmptyPasswords no

# Change to "no" to disable keyboard-interactive authentication.  Depending on
# the system's configuration, this may involve passwords, challenge-response,
# one-time passwords or some combination of these and other methods.
#KbdInteractiveAuthentication yes

#AllowAgentForwarding yes
#AllowTcpForwarding yes
#GatewayPorts no
#X11Forwarding no
#PrintMotd yes
#PrintLastLog yes
#TCPKeepAlive yes
#UseDNS no

# no default banner path
#Banner none

# override default of no subsystems
Subsystem	sftp	/usr/libexec/openssh/sftp-server

# Example of overriding settings on a per-user basis
#Match User anoncvs
#	X11Forwarding no
#	AllowTcpForwarding no
#	PermitTTY no
#	ForceCommand cvs server
`,
  '/etc/ssh/sshd_config.d/01-permitrootlogin.conf': '# This file has been generated by the Anaconda Installer.\n# Allow root to log in using ssh. Remove this file to opt-out.\nPermitRootLogin yes\n',
  '/etc/ssh/sshd_config.d/50-redhat.conf': '# This system is following system-wide crypto policy. The changes to\n# crypto properties (Ciphers, MACs, ...) will not have any effect in\n# this or following included files. To override some configuration option,\n# write it before this block or include it before this file.\n# Please, see manual pages for update-crypto-policies(8) and sshd_config(5).\nInclude /etc/crypto-policies/back-ends/opensshserver.config\n\nSyslogFacility AUTHPRIV\n\nKbdInteractiveAuthentication no\n\nGSSAPIAuthentication yes\nGSSAPICleanupCredentials no\n\nUsePAM yes\n\nX11Forwarding yes\n\n# It is recommended to use pam_motd in /etc/pam.d/sshd instead of PrintMotd,\n# as it is more configurable and versatile than the built-in version.\nPrintMotd no\n',
  '/etc/ssh/ssh_config': '# ssh_config(5)\nInclude /etc/ssh/ssh_config.d/*.conf\n',
  '/etc/chrony.conf': `# Use public servers from the pool.ntp.org project.
# Please consider joining the pool (https://www.pool.ntp.org/join.html).
pool 2.rhel.pool.ntp.org iburst

# Use NTP servers from DHCP.
sourcedir /run/chrony-dhcp

# Record the rate at which the system clock gains/losses time.
driftfile /var/lib/chrony/drift

# Allow the system clock to be stepped in the first three updates
# if its offset is larger than 1 second.
makestep 1.0 3

# Enable kernel synchronization of the real-time clock (RTC).
rtcsync

# Enable hardware timestamping on all interfaces that support it.
#hwtimestamp *

# Increase the minimum number of selectable sources required to adjust
# the system clock.
#minsources 2

# Allow NTP client access from local network.
#allow 192.168.0.0/16

# Serve time even if not synchronized to a time source.
#local stratum 10

# Require authentication (nts or key option) for all NTP sources.
#authselectmode require

# Specify file containing keys for NTP authentication.
keyfile /etc/chrony.keys

# Save NTS keys and cookies.
ntsdumpdir /var/lib/chrony

# Insert/delete leap seconds by slewing instead of stepping.
#leapsecmode slew

# Get TAI-UTC offset and leap seconds from the system tz database.
leapseclist /usr/share/zoneinfo/leap-seconds.list

# Specify directory for log files.
logdir /var/log/chrony

# Select which information is logged.
#log measurements statistics tracking
`,
  '/etc/rsyslog.conf': `# rsyslog configuration file

# For more information see /usr/share/doc/rsyslog-*/rsyslog_conf.html
# or latest version online at http://www.rsyslog.com/doc/rsyslog_conf.html
# If you experience problems, see http://www.rsyslog.com/doc/troubleshoot.html

#### GLOBAL DIRECTIVES ####

# Where to place auxiliary files
global(workDirectory="/var/lib/rsyslog")

# Use default timestamp format
module(load="builtin:omfile" Template="RSYSLOG_TraditionalFileFormat")

#### MODULES ####

module(load="imuxsock" 	  # provides support for local system logging (e.g. via logger command)
       SysSock.Use="off") # Turn off message reception via local log socket;
			  # local messages are retrieved through imjournal now.
module(load="imjournal" 	    # provides access to the systemd journal
       UsePid="system" # PID nummber is retrieved as the ID of the process the journal entry originates from
       FileCreateMode="0644" # Set the access permissions for the state file
       StateFile="imjournal.state") # File to store the position in the journal

# Include all config files in /etc/rsyslog.d/
include(file="/etc/rsyslog.d/*.conf" mode="optional")

#### RULES ####

# Log all kernel messages to the console.
# Logging much else clutters up the screen.
#kern.*                                                 /dev/console

# Log anything (except mail) of level info or higher.
# Don't log private authentication messages!
*.info;mail.none;authpriv.none;cron.none                /var/log/messages

# The authpriv file has restricted access.
authpriv.*                                              /var/log/secure

# Log all the mail messages in one place.
mail.*                                                  -/var/log/maillog


# Log cron stuff
cron.*                                                  /var/log/cron

# Everybody gets emergency messages
*.emerg                                                 :omusrmsg:*

# Save news errors of level crit and higher in a special file.
uucp,news.crit                                          /var/log/spooler

# Save boot messages also to boot.log
local7.*                                                /var/log/boot.log
`,
  '/etc/systemd/journald.conf': '#  This file is part of systemd.\n#\n# Entries in this file show the compile time defaults. Local configuration\n# should be created by either modifying this file (or a copy of it placed in\n# /etc/ if the original file is shipped in /usr/), or by creating "drop-ins" in\n# the /etc/systemd/journald.conf.d/ directory. The latter is generally\n# recommended. Defaults can be restored by simply deleting the main\n# configuration file.\n#\n# Use \'systemd-analyze cat-config systemd/journald.conf\' to display the full config.\n#\n# See journald.conf(5) for details.\n\n[Journal]\n#Storage=auto\n#Compress=yes\n#Seal=yes\n#SplitMode=uid\n#SyncIntervalSec=5m\n#RateLimitIntervalSec=30s\n#RateLimitBurst=10000\n#SystemMaxUse=\n#SystemKeepFree=\n#SystemMaxFileSize=\n#SystemMaxFiles=100\n#RuntimeMaxUse=\n#RuntimeKeepFree=\n#RuntimeMaxFileSize=\n#RuntimeMaxFiles=100\n#MaxRetentionSec=0\n#MaxFileSec=1month\n#ForwardToSyslog=no\n#ForwardToKMsg=no\n#ForwardToConsole=no\n#ForwardToWall=yes\n#TTYPath=/dev/console\n#MaxLevelStore=debug\n#MaxLevelSyslog=debug\n#MaxLevelKMsg=notice\n#MaxLevelConsole=info\n#MaxLevelWall=emerg\n#LineMax=48K\n#ReadKMsg=yes\n#Audit=yes\n',
  '/etc/selinux/config': `# This file controls the state of SELinux on the system.
# SELINUX= can take one of these three values:
#     enforcing - SELinux security policy is enforced.
#     permissive - SELinux prints warnings instead of enforcing.
#     disabled - No SELinux policy is loaded.
# See also:
# https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/10/html/using_selinux/changing-selinux-states-and-modes_using-selinux#changing-selinux-modes-at-boot-time_changing-selinux-states-and-modes
#
# NOTE: Up to RHEL 8 release included, SELINUX=disabled would also
# fully disable SELinux during boot. If you need a system with SELinux
# fully disabled instead of SELinux running with no policy loaded, you
# need to pass selinux=0 to the kernel command line. You can use grubby
# to persistently set the bootloader to boot with selinux=0:
#
#    grubby --update-kernel ALL --args selinux=0
#
# To revert back to SELinux enabled:
#
#    grubby --update-kernel ALL --remove-args selinux
#
SELINUX=enforcing
# SELINUXTYPE= can take one of these three values:
#     targeted - Targeted processes are protected,
#     minimum - Modification of targeted policy. Only selected processes are protected.
#     mls - Multi Level Security protection.
SELINUXTYPE=targeted
`,
  '/etc/default/grub': 'GRUB_TIMEOUT=5\nGRUB_DISTRIBUTOR="$(sed \'s, release .*$,,g\' /etc/system-release)"\nGRUB_DEFAULT=saved\nGRUB_DISABLE_SUBMENU=true\nGRUB_TERMINAL_OUTPUT="console"\nGRUB_CMDLINE_LINUX="crashkernel=2G-64G:256M,64G-:512M resume=/dev/mapper/rhel-swap rd.lvm.lv=rhel/root rd.lvm.lv=rhel/swap"\nGRUB_DISABLE_RECOVERY="true"\nGRUB_ENABLE_BLSCFG=true\n',
  '/etc/crontab': 'SHELL=/bin/bash\nPATH=/sbin:/bin:/usr/sbin:/usr/bin\nMAILTO=root\n\n# For details see man 4 crontabs\n\n# Example of job definition:\n# .---------------- minute (0 - 59)\n# |  .------------- hour (0 - 23)\n# |  |  .---------- day of month (1 - 31)\n# |  |  |  .------- month (1 - 12) OR jan,feb,mar,apr ...\n# |  |  |  |  .---- day of week (0 - 6) (Sunday=0 or 7) OR sun,mon,tue,wed,thu,fri,sat\n# |  |  |  |  |\n# *  *  *  *  * user-name  command to be executed\n',
  '/etc/cron.deny': '', '/etc/at.deny': '',
  '/etc/tuned/active_profile': 'virtual-guest\n', '/etc/tuned/profile_mode': 'auto\n', '/etc/tuned/tuned-main.conf': '# Global tuned configuration file.\ndaemon = 1\ndynamic_tuning = 0\nsleep_interval = 1\nupdate_interval = 10\n',
  '/etc/nsswitch.conf': 'passwd:     files systemd\nshadow:     files\ngroup:      files systemd\nhosts:      files dns myhostname\nservices:   files\nnetgroup:   files\nautomount:  files\naliases:    files\n',
  '/etc/services': 'tcpmux          1/tcp\necho            7/tcp\nftp-data        20/tcp\nftp             21/tcp\nssh             22/tcp                          # The Secure Shell (SSH) Protocol\ntelnet          23/tcp\nsmtp            25/tcp          mail\ndomain          53/tcp                          # name-domain server\ndomain          53/udp\nhttp            80/tcp          www www-http    # WorldWideWeb HTTP\nkerberos        88/tcp          kerberos5 krb5  # Kerberos v5\npop3            110/tcp         pop-3           # POP version 3\nsunrpc          111/tcp         portmapper rpcbind\nntp             123/udp                         # Network Time Protocol\nimap            143/tcp         imap2\nsnmp            161/udp\nldap            389/tcp\nhttps           443/tcp                         # http protocol over TLS/SSL\nsyslog          514/udp\nnfs             2049/tcp        nfsd shilp      # Network File System\nmysql           3306/tcp                        # MySQL\npostgresql      5432/tcp        postgres        # POSTGRES\nhttp-alt        8080/tcp        webcache        # WWW caching service\n',
  '/etc/protocols': 'ip\t0\tIP\nicmp\t1\tICMP\ntcp\t6\tTCP\nudp\t17\tUDP\n',
  '/etc/pki/rpm-gpg/RPM-GPG-KEY-redhat-release': '-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nmQINBErgSTsBEACh2A4b0O9t+vzC9VrVtL1AKvUWi9OPCjkvR7Xd8DtJxeeMZ5eF\n0HtzIG58qDRybwUe89FZprB1ffuUKzdE+HcL3FbNWSSOXVjZIersdXyH3NvnLLLF\n-----END PGP PUBLIC KEY BLOCK-----\n',
  '/etc/exports': '',
  '/etc/fstab.d/': null,
  '/var/log/messages': '', '/var/log/secure': '', '/var/log/cron': '', '/var/log/maillog': '', '/var/log/boot.log': '', '/var/log/dnf.log': '', '/var/log/lastlog': '', '/var/log/wtmp': '', '/var/log/btmp': '',
  '/var/lib/chrony/drift': '-12.342 0.071\n',
  '/usr/share/zoneinfo/leap-seconds.list': '#\tIn the following text, the symbol \'#\' introduces\n#\ta comment, which continues from that symbol until\n#\tthe end of the line.\n3692217600\t37\t# 1 Jan 2017\n',
  '/etc/mime.types': 'text/html\t\t\t\t\thtml htm shtml\ntext/plain\t\t\t\t\tasc txt text pot brf srt\napplication/json\t\t\t\tjson\n',
  '/etc/hosts.allow': '', '/etc/hosts.deny': '',
  '/etc/sysconfig/sshd': '# Configuration file for the sshd service.\n', '/etc/sysconfig/chronyd': '# Command-line options for chronyd\nOPTIONS="-F 2"\n', '/etc/sysconfig/httpd': '', '/etc/sysconfig/crond': '# Settings for the CRON daemon.\nCRONDARGS=\n', '/etc/sysconfig/firewalld': '# firewalld command line args\nFIREWALLD_ARGS=\n', '/etc/sysconfig/rsyslog': 'SYSLOGD_OPTIONS=""\n',
  '/etc/security/limits.conf': '# /etc/security/limits.conf\n#\n#<domain>      <type>  <item>         <value>\n#\n\n#*               soft    core            0\n#@student        hard    nproc           20\n\n# End of file\n',
  '/etc/security/pwquality.conf': '# Configuration for systemwide password quality limits\n# minlen = 8\n',
  '/etc/logrotate.conf': '# see "man logrotate" for details\n\n# global options do not affect preceding include directives\n\n# rotate log files weekly\nweekly\n\n# keep 4 weeks worth of backlogs\nrotate 4\n\n# create new (empty) log files after rotating old ones\ncreate\n\n# use date as a suffix of the rotated file\ndateext\n\n# packages drop log rotation information into this directory\ninclude /etc/logrotate.d\n',
  '/etc/vimrc': '" vimrc\nset nocompatible\nsyntax on\n', '/etc/nanorc': '## nanorc\n',
  '/etc/hostname': '',
  '/etc/locale.conf': 'LANG="en_US.UTF-8"\n', '/etc/vconsole.conf': 'KEYMAP="us"\nFONT="eurlatgr"\n',
  '/etc/dnf/dnf.conf': '[main]\ngpgcheck=1\ninstallonly_limit=3\nclean_requirements_on_remove=True\nbest=False\nskip_if_unavailable=False\n',
  '/etc/yum.repos.d/': null,
  '/etc/sudoers.d/': null, '/etc/profile.d/': null, '/etc/cron.d/': null, '/etc/cron.daily/': null, '/etc/cron.hourly/': null, '/etc/cron.weekly/': null, '/etc/cron.monthly/': null,
  '/etc/systemd/system/': null, '/etc/systemd/journald.conf.d/': null, '/etc/rsyslog.d/': null, '/etc/ssh/ssh_config.d/': null, '/etc/logrotate.d/': null, '/etc/modprobe.d/': null, '/etc/sysctl.d/': null, '/etc/tmpfiles.d/': null, '/etc/udev/rules.d/': null,
  '/var/spool/cron/': null, '/var/spool/at/': null, '/var/spool/mail/': null, '/var/lib/rsyslog/': null, '/var/lib/flatpak/': null, '/var/cache/dnf/': null, '/var/lib/nfs/': null, '/var/log/chrony/': null, '/var/log/audit/': null, '/var/log/tuned/': null,
  '/usr/libexec/openssh/sftp-server': null, '/usr/lib/systemd/systemd-journald': null, '/usr/lib/systemd/systemd-logind': null,
  '/usr/share/doc/': null, '/usr/share/man/man1/': null, '/usr/share/man/man5/': null, '/usr/share/man/man8/': null, '/usr/share/zoneinfo/America/': null, '/usr/share/zoneinfo/Europe/': null, '/usr/share/zoneinfo/Asia/': null,
  '/usr/local/bin/': null, '/usr/local/sbin/': null, '/usr/local/lib/': null, '/usr/local/share/': null, '/usr/local/etc/': null, '/usr/local/include/': null, '/usr/local/src/': null, '/usr/local/games/': null, '/usr/local/libexec/': null,
  '/srv/': null, '/opt/': null, '/mnt/': null, '/media/': null, '/home/': null,
};
function bigFile(P, path, sz, c) { if (!tryResolve(P, dirname(path))) mkdirP(P, dirname(path), 0o755, true); const r = writeFile(P, path, ''); r.n.sz = sz; r.n.d = '\0'; r.n.d = ''; r.n.sz = sz; if (c) r.n.c = c; return r; }
function putFile(P, path, data, mode, owner) {
  if (path.endsWith('/')) { if (!tryResolve(P, path)) mkdirP(P, path, mode || 0o755, true); return; }
  if (!tryResolve(P, dirname(path))) mkdirP(P, dirname(path), 0o755, true);
  if (data == null) { const r = writeFile(P, path, STUB + basename(path) + '\n'); r.n.m = 0o755; return r; }
  const r = writeFile(P, path, data);
  r.n.m = mode != null ? mode : 0o644;
  if (owner) { r.n.u = owner[0]; r.n.g = owner[1]; }
  return r;
}

function buildHost(W, name, ip, o) {
  const h = {
    name, ip, mac: `52:54:00:${hex(2)}:${hex(2)}:${hex(2)}`, ll6: `fe80::5054:ff:fe${hex(2)}:${hex(4)}/64`, machineId: hex(32), kernel: KVER,
    blk: {}, lvm: {}, pkgs: {}, sel: { fcontext: [], equiv: [], ports: [], bools: {} }, fw: fwDefault(), at: [], atNext: 1, journal: [], journalPersistent: false,
    hostKeyBlob: B64RAW(68), dmNext: 0, dnfCache: {}, installedAt: now() - 86400000 * 3, flatpak: { remotes: {}, apps: {} }, rt: { mounts: [], swaps: [], active: {}, failed: {}, procs: [], ifaces: [], selinux: 'Enforcing', bools: {}, hostname: name + '.lab.example.com', journal: [] },
  };
  Object.defineProperty(h, '_W', { value: W, enumerable: false, writable: true, configurable: true });
  W.hosts[name] = h;
  // disks
  const disk = (n, mib, min) => { h.blk[n] = { name: n, t: 'disk', mib, fs: null, pv: null, pt: null, maj: 252, min, flags: [] }; };
  disk('vda', 20480, 0);
  if (o.extraDisks) { disk('vdb', 10240, 16); disk('vdc', 5120, 32); }
  h.blk.vda.pt = 'gpt';
  h.blk.vda1 = { name: 'vda1', t: 'part', parent: 'vda', num: 1, start: 1, end: 1025, mib: 1024, pname: '', ptype: 'primary', fstype: 'xfs', flags: ['bls_boot'], fs: null, pv: null, maj: 252, min: 1, partuuid: uuid() };
  h.blk.vda2 = { name: 'vda2', t: 'part', parent: 'vda', num: 2, start: 1025, end: 20479.98, mib: 19454.98, pname: '', ptype: 'primary', fstype: '', flags: ['lvm'], fs: null, pv: { uuid: `${hex(6)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(6)}`, vg: 'rhel' }, maj: 252, min: 2, partuuid: uuid() };
  const tot = pvExtents(h.blk.vda2.mib, 4);
  h.lvm.rhel = { uuid: hex(6), pe: 4, pvs: ['vda2'], lvs: { root: { le: tot - 512, uuid: hex(6) }, swap: { le: 512, uuid: hex(6) } } };
  h.blk['dm-0'] = { name: 'dm-0', t: 'lvm', vg: 'rhel', lv: 'root', dmn: 0, maj: 253, min: 0, fs: null, pv: null };
  h.blk['dm-1'] = { name: 'dm-1', t: 'lvm', vg: 'rhel', lv: 'swap', dmn: 1, maj: 253, min: 1, fs: null, pv: null };
  h.dmNext = 2;
  const rootFs = mkfsObj(W, 'xfs', (tot - 512) * 4, {}); W.fs[rootFs].baseUsed = 1900;
  const bootFs = mkfsObj(W, 'xfs', 1024, {}); W.fs[bootFs].baseUsed = 290;
  const swapFs = 'f' + (W.nf++); W.fs[swapFs] = { id: swapFs, type: 'swap', mib: 2048, uuid: uuid(), label: '', root: null };
  h.blk['dm-0'].fs = rootFs; h.blk.vda1.fs = bootFs; h.blk['dm-1'].fs = swapFs;
  h.rt.mounts = [{ mp: '/', src: '/dev/mapper/rhel-root', dev: 'dm-0', fsid: rootFs, type: 'xfs', opts: 'rw' }, { mp: '/boot', src: '/dev/vda1', dev: 'vda1', fsid: bootFs, type: 'xfs', opts: 'rw' }];
  const P = rootCtx(W, h);
  // skeleton
  W.ino[W.fs[rootFs].root].m = 0o555;
  for (const d of ['usr', 'usr/bin', 'usr/sbin', 'usr/lib', 'usr/lib64', 'usr/libexec', 'usr/share', 'usr/include', 'usr/src', 'etc', 'var', 'var/log', 'var/lib', 'var/spool', 'var/cache', 'var/opt', 'var/empty', 'var/www', 'usr/lib/systemd/system', 'usr/share/man', 'run', 'proc', 'sys', 'dev', 'boot', 'root', 'home', 'tmp', 'var/tmp', 'afs']) mkdirP(P, '/' + d, 0o755, true);
  for (const [l, t] of [['bin', 'usr/bin'], ['sbin', 'usr/sbin'], ['lib', 'usr/lib'], ['lib64', 'usr/lib64'], ['var/run', '../run'], ['var/lock', '../run/lock'], ['var/mail', 'spool/mail']]) createNode(P, '/' + l, 'l', 0o777, { l: t }, { noUmask: true });
  resolve(P, '/tmp').n.m = 0o1777; resolve(P, '/var/tmp').n.m = 0o1777; resolve(P, '/root').n.m = 0o550; resolve(P, '/proc').n.m = 0o555; resolve(P, '/sys').n.m = 0o555; resolve(P, '/boot').n.m = 0o555;
  for (const f of Object.keys(FILES)) putFile(P, f, FILES[f]);
  resolve(P, '/var/spool/cron').n.m = 0o700; resolve(P, '/var/spool/at').n.m = 0o700; resolve(P, '/var/spool/mail').n.m = 0o775; resolve(P, '/var/spool/mail').n.g = 12;
  resolve(P, '/var/log/secure').n.m = 0o600; resolve(P, '/var/log/messages').n.m = 0o600; resolve(P, '/var/log/cron').n.m = 0o600; resolve(P, '/var/log/maillog').n.m = 0o600; resolve(P, '/var/log/audit').n.m = 0o700;
  resolve(P, '/etc/sudoers').n.m = 0o440; resolve(P, '/etc/sudoers.d').n.m = 0o750; resolve(P, '/root/anaconda-ks.cfg').n.m = 0o600;
  writeFile(P, '/etc/machine-id', h.machineId + '\n'); resolve(P, '/etc/machine-id').n.m = 0o444;
  writeFile(P, '/etc/hostname', h.rt.hostname + '\n');
  writeFile(P, '/etc/hosts', `127.0.0.1   localhost localhost.localdomain localhost4 localhost4.localdomain4\n::1         localhost localhost.localdomain localhost6 localhost6.localdomain6\n10.0.10.11 node1.lab.example.com node1\n10.0.10.12 node2.lab.example.com node2\n`);
  createNode(P, '/etc/localtime', 'l', 0o777, { l: '../usr/share/zoneinfo/UTC' }, { noUmask: true });
  createNode(P, '/etc/system-release', 'l', 0o777, { l: 'redhat-release' }, { noUmask: true });
  createNode(P, '/etc/mtab', 'l', 0o777, { l: '../proc/self/mounts' }, { noUmask: true });
  createNode(P, '/etc/grub2.cfg', 'l', 0o777, { l: '../boot/grub2/grub.cfg' }, { noUmask: true });
  for (const z of ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Sao_Paulo', 'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Asia/Tokyo', 'Asia/Kolkata', 'Asia/Singapore', 'UTC']) putFile(P, '/usr/share/zoneinfo/' + z, 'TZif2\n', 0o644);
  // big files for find exercises
  bigFile(P, '/etc/selinux/targeted/policy/policy.33', 3710441); bigFile(P, '/etc/udev/hwdb.bin', 11312040); bigFile(P, '/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem', 220000); bigFile(P, '/etc/services.db', 1638912);
  for (const f of SHARED_CONF) putFile(P, f, `# ${basename(f)}\n# sample configuration shipped in /usr/share\n`);
  for (const f of ['/usr/share/doc/bash/README', '/usr/share/doc/chrony/README', '/usr/share/doc/openssh/README', '/usr/share/licenses/bash/COPYING']) putFile(P, f, `${f}\n`);
  for (const d of ['/usr/lib64/libc.so.6', '/usr/lib64/libselinux.so.1', '/usr/lib64/libsystemd.so.0']) bigFile(P, d, 2100000);
  // packages
  for (const n of BASE_PKGS) { if (n === 'rpcbind' || (n === 'bzip2' && o.node === 'node1') || (n === 'tar' && false)) continue; installPkg(h, W, n, { repo: 'anaconda' }); }
  for (const d of Object.keys(EXTRA_BINS)) for (const b of EXTRA_BINS[d]) if (!tryResolve(P, `${d}/${b}`)) { const r = createNode(P, `${d}/${b}`, 'f', SPECIAL_MODES[b] || 0o755, { d: STUB + b + '\n', sz: binSize(b) }, { noUmask: true }); r.n.c = 'bin_t'; }
  for (const u of Object.keys(TARGETS)) if (TARGETS[u]) putFile(P, '/usr/lib/systemd/system/' + u, TARGETS[u]);
  createNode(P, '/usr/lib/systemd/system/default.target', 'l', 0o777, { l: 'graphical.target' }, { noUmask: true });
  for (const t of Object.keys(ENABLED)) { mkdirP(P, `/etc/systemd/system/${t}.wants`, 0o755, true); for (const u of ENABLED[t]) { if (!tryResolve(P, '/usr/lib/systemd/system/' + u)) continue; createNode(P, `/etc/systemd/system/${t}.wants/${u}`, 'l', 0o777, { l: '/usr/lib/systemd/system/' + u }, { noUmask: true }); } }
  createNode(P, '/etc/systemd/system/default.target', 'l', 0o777, { l: '/usr/lib/systemd/system/multi-user.target' }, { noUmask: true });
  createNode(P, '/etc/systemd/system/dbus.service', 'l', 0o777, { l: '/usr/lib/systemd/system/dbus-broker.service' }, { noUmask: true });
  createNode(P, '/etc/systemd/system/dbus-org.fedoraproject.FirewallD1.service', 'l', 0o777, { l: '/usr/lib/systemd/system/firewalld.service' }, { noUmask: true });
  // accounts
  const sys = [['root', 0, 0, 'root', '/root', '/bin/bash'], ['bin', 1, 1, 'bin', '/bin', '/usr/sbin/nologin'], ['daemon', 2, 2, 'daemon', '/sbin', '/usr/sbin/nologin'], ['adm', 3, 4, 'adm', '/var/adm', '/usr/sbin/nologin'], ['lp', 4, 7, 'lp', '/var/spool/lpd', '/usr/sbin/nologin'], ['sync', 5, 0, 'sync', '/sbin', '/bin/sync'], ['shutdown', 6, 0, 'shutdown', '/sbin', '/sbin/shutdown'], ['halt', 7, 0, 'halt', '/sbin', '/sbin/halt'], ['mail', 8, 12, 'mail', '/var/spool/mail', '/usr/sbin/nologin'], ['operator', 11, 0, 'operator', '/root', '/usr/sbin/nologin'], ['games', 12, 100, 'games', '/usr/games', '/usr/sbin/nologin'], ['ftp', 14, 50, 'FTP User', '/var/ftp', '/usr/sbin/nologin'], ['nobody', 65534, 65534, 'Kernel Overflow User', '/', '/usr/sbin/nologin'], ['dbus', 81, 81, 'System Message Bus', '/', '/usr/sbin/nologin'], ['systemd-coredump', 999, 997, 'systemd Core Dumper', '/', '/usr/sbin/nologin'], ['systemd-network', 192, 192, 'systemd Network Management', '/', '/usr/sbin/nologin'], ['tss', 59, 59, 'Account used for TPM access', '/', '/usr/sbin/nologin'], ['polkitd', 114, 114, 'User for polkitd', '/', '/usr/sbin/nologin'], ['chrony', 991, 991, 'chrony system user', '/var/lib/chrony', '/sbin/nologin'], ['sshd', 74, 74, 'Privilege-separated SSH', '/usr/share/empty.sshd', '/usr/sbin/nologin'], ['tcpdump', 72, 72, 'tcpdump', '/', '/usr/sbin/nologin'], ['student', 1000, 1000, 'student', '/home/student', '/bin/bash']];
  const grps = [['root', 0, ''], ['bin', 1, ''], ['daemon', 2, ''], ['sys', 3, ''], ['adm', 4, ''], ['tty', 5, ''], ['disk', 6, ''], ['lp', 7, ''], ['mem', 8, ''], ['kmem', 9, ''], ['wheel', 10, 'student'], ['cdrom', 11, ''], ['mail', 12, ''], ['man', 15, ''], ['dialout', 18, ''], ['floppy', 19, ''], ['games', 20, ''], ['tape', 33, ''], ['video', 39, ''], ['ftp', 50, ''], ['lock', 54, ''], ['audio', 63, ''], ['users', 100, ''], ['nobody', 65534, ''], ['utmp', 22, ''], ['utempter', 35, ''], ['input', 999, ''], ['kvm', 36, ''], ['render', 998, ''], ['systemd-journal', 190, ''], ['systemd-coredump', 997, ''], ['dbus', 81, ''], ['systemd-network', 192, ''], ['tss', 59, ''], ['polkitd', 114, ''], ['ssh_keys', 101, ''], ['chrony', 991, ''], ['sshd', 74, ''], ['tcpdump', 72, ''], ['student', 1000, '']];
  writeFileRoot(P, '/etc/passwd', ''); writeFileRoot(P, '/etc/group', ''); writeFileRoot(P, '/etc/shadow', ''); writeFileRoot(P, '/etc/gshadow', '');
  putPasswd(P, sys.map(([n, uid, gid, gecos, home, shell]) => ({ name: n, pw: 'x', uid, gid, gecos, home, shell })));
  putGroup(P, grps.map(([n, gid, mem]) => ({ name: n, pw: 'x', gid, mem: mem ? mem.split(',') : [] })));
  const day = String(today() - 3);
  putShadow(P, sys.map(([n]) => ({ name: n, hash: n === 'root' ? mkHash('redhat') : n === 'student' ? mkHash('student') : '*', last: day, min: n === 'root' || n === 'student' ? '0' : '', max: n === 'root' || n === 'student' ? '99999' : '', warn: n === 'root' || n === 'student' ? '7' : '', inact: '', expire: '', res: '' })));
  const gsh = grps.map(([n, , mem]) => `${n}:!::${mem}`).join('\n') + '\n'; const gr = writeFileRoot(P, '/etc/gshadow', gsh); gr.n.m = 0; gr.n.c = 'shadow_t';
  mkdirP(P, '/home/student', 0o700, true); const hs = resolve(P, '/home/student'); hs.n.u = 1000; hs.n.g = 1000;
  for (const f of ['.bash_logout', '.bash_profile', '.bashrc']) { const r = writeFile(P, '/home/student/' + f, FILES['/etc/skel/' + f]); r.n.u = 1000; r.n.g = 1000; }
  const mb = writeFile(P, '/var/spool/mail/student', ''); mb.n.u = 1000; mb.n.g = 12; mb.n.m = 0o660;
  // network profile
  mkdirP(P, NMDIR, 0o755, true);
  const prof = { file: `${NMDIR}/enp0s1.nmconnection`, S: {}, id: 'enp0s1', uuid: uuid(), type: 'ethernet' };
  setIni(prof, 'connection', 'id', 'enp0s1'); setIni(prof, 'connection', 'uuid', prof.uuid); setIni(prof, 'connection', 'type', 'ethernet'); setIni(prof, 'connection', 'autoconnect-priority', '-999'); setIni(prof, 'connection', 'interface-name', 'enp0s1'); setIni(prof, 'connection', 'timestamp', String(Math.floor(now() / 1000) - 86400));
  prof.S.ethernet = {};
  setIni(prof, 'ipv4', 'address1', `${ip}/24,${NET.gw}`); setIni(prof, 'ipv4', 'dns', `${NET.dns};`); setIni(prof, 'ipv4', 'method', 'manual');
  setIni(prof, 'ipv6', 'addr-gen-mode', 'eui64'); setIni(prof, 'ipv6', 'method', 'auto');
  prof.S.proxy = {};
  nmWrite(h, W, prof);
  // boot loader
  const bls = `${h.machineId}-${KVER}`;
  mkdirP(P, '/boot/loader/entries', 0o755, true); mkdirP(P, '/boot/grub2', 0o700, true); mkdirP(P, '/boot/efi', 0o700, true);
  const opts = `root=/dev/mapper/rhel-root ro crashkernel=2G-64G:256M,64G-:512M resume=/dev/mapper/rhel-swap rd.lvm.lv=rhel/root rd.lvm.lv=rhel/swap`;
  putFile(P, `/boot/loader/entries/${bls}.conf`, `title ${OSNAME} (${KVER.replace(/\.x86_64$/, '.x86_64')})\nversion ${KVER}\nlinux /vmlinuz-${KVER}\ninitrd /initramfs-${KVER}.img $tuned_initrd\noptions ${opts} $tuned_params\ngrub_users $grub_users\ngrub_arg --unrestricted\ngrub_class rhel\n`);
  putFile(P, `/boot/loader/entries/${h.machineId}-0-rescue.conf`, `title ${OSNAME} (0-rescue-${h.machineId})\nversion 0-rescue-${h.machineId}\nlinux /vmlinuz-0-rescue-${h.machineId}\ninitrd /initramfs-0-rescue-${h.machineId}.img\noptions ${opts}\ngrub_users $grub_users\ngrub_arg --unrestricted\ngrub_class rhel\n`);
  bigFile(P, `/boot/vmlinuz-${KVER}`, 15728640); bigFile(P, `/boot/initramfs-${KVER}.img`, 39845888); bigFile(P, `/boot/System.map-${KVER}`, 10485760); putFile(P, `/boot/config-${KVER}`, 'CONFIG_XFS_FS=m\n');
  bigFile(P, `/boot/vmlinuz-0-rescue-${h.machineId}`, 15728640); bigFile(P, `/boot/initramfs-0-rescue-${h.machineId}.img`, 99614720);
  putFile(P, '/boot/grub2/grubenv', `# GRUB Environment Block\nsaved_entry=${bls}\nboot_success=0\n${'#'.repeat(900)}\n`);
  putFile(P, '/boot/grub2/grub.cfg', '');
  // fstab
  writeFile(P, '/etc/fstab', `\n#\n# /etc/fstab\n# Created by anaconda on ${strftime('%a %b %e %H:%M:%S %Y', now() - 86400000 * 3, 'UTC')}\n#\n# Accessible filesystems, by reference, are maintained under '/dev/disk/'.\n# See man pages fstab(5), findfs(8), mount(8) and/or blkid(8) for more info.\n#\n# After editing this file, run 'systemctl daemon-reload' to update systemd\n# units generated from this file.\n#\n/dev/mapper/rhel-root   /                       xfs     defaults        0 0\nUUID=${W.fs[bootFs].uuid} /boot                   xfs     defaults        0 0\n/dev/mapper/rhel-swap   none                    swap    defaults        0 0\n`);
  // ssh host keys
  mkdirP(P, '/etc/ssh', 0o755, true);
  for (const t of ['ecdsa', 'ed25519', 'rsa']) { const k = sshKeyPair(t, ''); const a = putFile(P, `/etc/ssh/ssh_host_${t}_key`, k.priv, 0o600); a.n.g = 101; putFile(P, `/etc/ssh/ssh_host_${t}_key.pub`, k.pub, 0o644); }
  return h;
}
function finishImage(W) {
  // grub.cfg + labels + root ssh trust (node1 -> node2)
  for (const name of Object.keys(W.hosts)) {
    const h = W.hosts[name];
    const P = rootCtx(W, h);
    const c = { h, W, P, out() {}, err() {} };
    const cfgOut = new BufWriter();
    void cfgOut;
    const kv = grubDefaultCfg(h, W); void kv;
    writeFile(P, '/boot/grub2/grub.cfg', `#\n# DO NOT EDIT THIS FILE\n#\n# It is automatically generated by grub2-mkconfig using templates\n# from /etc/grub.d and settings from /etc/default/grub\n#\n\n### BEGIN /etc/grub.d/00_header ###\nset pager=1\n\nterminal_output console\nif [ x$feature_timeout_style = xy ] ; then\n  set timeout_style=menu\n  set timeout=5\n# Fallback normal timeout code in case the timeout_style feature is\n# unavailable.\nelse\n  set timeout=5\nfi\n### END /etc/grub.d/00_header ###\n\n### BEGIN /etc/grub.d/10_linux ###\ninsmod part_gpt\ninsmod xfs\nset root='hd0,gpt2'\nblscfg\n### END /etc/grub.d/10_linux ###\n`);
    resolve(P, '/boot/grub2/grub.cfg').n.m = 0o600;
    relabel(c, '/', { R: true, F: true });
    for (const p of ['/etc/passwd', '/etc/group']) resolve(P, p).n.c = 'passwd_file_t';
    for (const p of ['/etc/shadow', '/etc/gshadow']) resolve(P, p).n.c = 'shadow_t';
    resolve(P, '/').n.c = 'root_t';
  }
  const n1 = W.hosts.node1, n2 = W.hosts.node2;
  if (n1 && n2) {
    const P1 = rootCtx(W, n1), P2 = rootCtx(W, n2);
    const kp = sshKeyPair('ed25519', 'root@node1.lab.example.com');
    ensureSshDir(P1, '/root', 0, 0); ensureSshDir(P2, '/root', 0, 0);
    putFile(P1, '/root/.ssh/id_ed25519', kp.priv, 0o600).n.c = 'ssh_home_t';
    putFile(P1, '/root/.ssh/id_ed25519.pub', kp.pub, 0o644).n.c = 'ssh_home_t';
    putFile(P1, '/root/.ssh/known_hosts', `node2.lab.example.com,10.0.10.12 ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBB${n2.hostKeyBlob}\n`, 0o644).n.c = 'ssh_home_t';
    putFile(P2, '/root/.ssh/authorized_keys', kp.pub, 0o600).n.c = 'ssh_home_t';
  }
}
function newLab() {
  const W = newWorld();
  W.v = 2; W.ver = WORLD_VER; W.created = now();
  buildHost(W, 'node1', '10.0.10.11', { node: 'node1' });
  buildHost(W, 'node2', '10.0.10.12', { node: 'node2', extraDisks: true });
  finishImage(W);
  for (const n of Object.keys(W.hosts)) { W.hosts[n].rt = { up: false, mounts: [], swaps: [], ifaces: [], active: {}, failed: {}, procs: [], journal: [], bools: {}, selinux: 'Enforcing', hostname: n }; }
  return W;
}
function attachWorld(W) { for (const n of Object.keys(W.hosts)) Object.defineProperty(W.hosts[n], '_W', { value: W, enumerable: false, writable: true, configurable: true }); if (SIMHOOKS.migrateWorld) SIMHOOKS.migrateWorld(W); return W; }

// ---------- /proc and character devices ----------
SIMHOOKS.charDev = (P, r) => {
  const h = P.h, d = r.n.dev || '';
  switch (d) {
    case 'zero': return '\0'.repeat(64);
    case 'urandom': case 'random': { let s = ''; for (let i = 0; i < 64; i++) s += String.fromCharCode(Math.floor(RAND() * 256)); return s; }
    case 'proc:cmdline': return h.rt.cmdline + '\n';
    case 'proc:mounts': return h.rt.mounts.map((m) => `${m.src} ${m.mp} ${m.type} ${m.opts} 0 0\n`).join('');
    case 'proc:swaps': return 'Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n' + h.rt.swaps.map((s) => `${pad('/dev/' + s.dev, 40)}partition\t${Math.round(blkSize(h, s.dev) * 1024)}\t\t0\t\t${s.prio}\n`).join('');
    case 'proc:meminfo': { const sw = SIMHOOKS.swapTotal(h) * 1024; return `MemTotal:        3735112 kB\nMemFree:         2861208 kB\nMemAvailable:    3289564 kB\nBuffers:            4216 kB\nCached:           601244 kB\nSwapCached:            0 kB\nSwapTotal:       ${lpad(sw, 7)} kB\nSwapFree:        ${lpad(sw, 7)} kB\n`; }
    case 'proc:cpuinfo': return 'processor\t: 0\nvendor_id\t: GenuineIntel\nmodel name\t: Intel(R) Xeon(R) CPU\ncpu MHz\t\t: 2394.454\ncpu cores\t: 2\n\nprocessor\t: 1\nvendor_id\t: GenuineIntel\nmodel name\t: Intel(R) Xeon(R) CPU\ncpu MHz\t\t: 2394.454\ncpu cores\t: 2\n';
    case 'proc:version': return `Linux version ${h.kernel} (mockbuild@x86-64-01.build.eng.rdu2.redhat.com) (gcc (GCC) 14.2.1 20250110 (Red Hat 14.2.1-7), GNU ld version 2.41-53.el10) #1 SMP PREEMPT_DYNAMIC ${strftime('%a %b %e %H:%M:%S EDT %Y', now() - 86400000 * 40, 'UTC')}\n`;
    case 'proc:uptime': { const s = (now() - h.rt.bootAt) / 1000; return `${s.toFixed(2)} ${(s * 1.9).toFixed(2)}\n`; }
    case 'proc:loadavg': return `${h.rt.procs.some((p) => p.cpu > 50) ? '1.02 0.98 0.71' : '0.00 0.01 0.05'} 2/180 ${h.rt.nextPid}\n`;
    case 'proc:hostname': return h.rt.hostname + '\n';
    case 'proc:filesystems': return 'nodev\tsysfs\nnodev\ttmpfs\nnodev\tproc\nnodev\tdevtmpfs\nnodev\tautofs\n\txfs\n\text4\n\tvfat\nnodev\tnfs\nnodev\tnfs4\n';
    case 'proc:partitions': return 'major minor  #blocks  name\n\n' + blkNames(h).map((n) => `${lpad(h.blk[n].maj, 4)} ${lpad(h.blk[n].min, 8)} ${lpad(Math.round(blkSize(h, n) * 1024), 10)} ${n}\n`).join('');
    case 'proc:selinux_enforce': return h.rt.selinux === 'Enforcing' ? '1' : '0';
    case 'proc:osrelease': return h.kernel + '\n';
  }
  return '';
};
SIMHOOKS.swapTotal = (h) => h.rt.swaps.reduce((t, s) => t + blkSize(h, s.dev), 0);
function mkProc(W, h) {
  const root = mkino(W, 'd', 0o555, 0, 0, { c: 'proc_t' });
  const add = (parent, name, dev) => { W.ino[parent].k[name] = mkino(W, 'c', 0o444, 0, 0, { dev, c: 'proc_t' }); };
  for (const n of ['cmdline', 'mounts', 'swaps', 'meminfo', 'cpuinfo', 'version', 'uptime', 'loadavg', 'filesystems', 'partitions']) add(root, n, 'proc:' + n);
  const sys = mkino(W, 'd', 0o555, 0, 0, { c: 'proc_t' }); W.ino[root].k.sys = sys;
  const kern = mkino(W, 'd', 0o555, 0, 0, { c: 'sysctl_kernel_t' }); W.ino[sys].k.kernel = kern; add(kern, 'hostname', 'proc:hostname'); add(kern, 'osrelease', 'proc:osrelease');
  const self = mkino(W, 'd', 0o555, 0, 0, { c: 'proc_t' }); W.ino[root].k.self = self; add(self, 'mounts', 'proc:mounts');
  const sysfs = mkino(W, 'd', 0o555, 0, 0, { c: 'sysfs_t' });
  const fsd = mkino(W, 'd', 0o755, 0, 0, { c: 'sysfs_t' }); W.ino[sysfs].k.fs = fsd;
  const sel = mkino(W, 'd', 0o755, 0, 0, { c: 'security_t' }); W.ino[fsd].k.selinux = sel; add(sel, 'enforce', 'proc:selinux_enforce');
  const run = mkino(W, 'd', 0o755, 0, 0, { c: 'var_run_t' });
  for (const d of ['lock', 'user', 'systemd', 'chrony', 'NetworkManager', 'sshd', 'tuned', 'log']) W.ino[run].k[d] = mkino(W, 'd', 0o755, 0, 0, { c: 'var_run_t' });
  const shm = mkino(W, 'd', 0o1777, 0, 0, { c: 'tmpfs_t' });
  return { proc: root, sys: sysfs, run, shm };
}
function freeRuntime(W, h) {
  if (!h.rt) return;
  for (const id of h.rt.tmpIno || []) freeIno(W, id);
  if (h.rt.initrdRoot) freeIno(W, h.rt.initrdRoot);
  for (const m of h.rt.mounts || []) if (m.autofsRoot && m.rootId) freeIno(W, m.rootId);
}
function ensureDevNodes(W, h) {
  const P = rootCtx(W, h);
  const dev = resolve(P, '/dev');
  const chr = (n, dv, mode, ctx, g) => { if (dev.n.k[n] == null) dev.n.k[n] = mkino(W, 'c', mode, 0, g || 0, { dev: dv, c: ctx }); };
  chr('null', 'null', 0o666, 'null_device_t'); chr('zero', 'zero', 0o666, 'zero_device_t'); chr('urandom', 'urandom', 0o666, 'urandom_device_t'); chr('random', 'random', 0o666, 'random_device_t'); chr('tty', 'tty', 0o666, 'devtty_t', 5); chr('console', 'console', 0o600, 'console_device_t'); chr('kmsg', 'kmsg', 0o644, 'kmsg_device_t');
  if (dev.n.k.stdin == null) { dev.n.k.stdin = mkino(W, 'l', 0o777, 0, 0, { l: '/proc/self/fd/0', c: 'device_t' }); dev.n.k.stdout = mkino(W, 'l', 0o777, 0, 0, { l: '/proc/self/fd/1', c: 'device_t' }); dev.n.k.stderr = mkino(W, 'l', 0o777, 0, 0, { l: '/proc/self/fd/2', c: 'device_t' }); }
  if (dev.n.k.shm == null) dev.n.k.shm = mkino(W, 'd', 0o1777, 0, 0, { c: 'tmpfs_t' });
  if (dev.n.k.pts == null) dev.n.k.pts = mkino(W, 'd', 0o755, 0, 0, { c: 'devpts_t' });
  if (dev.n.k.cdrom == null) dev.n.k.cdrom = mkino(W, 'l', 0o777, 0, 0, { l: 'sr0', c: 'device_t' });
  return dev.id;
}

// ---------- boot ----------
// what GRUB sees: the root LV plus the /boot partition, whatever the running state is
function bootView(h, W, fn) {
  const saved = h.rt;
  const bootDev = Object.keys(h.blk).find((n) => (h.blk[n].flags || []).includes('bls_boot')) || 'vda1';
  h.rt = Object.assign({}, saved || {}, { mounts: [{ mp: '/', src: '/dev/mapper/rhel-root', dev: 'dm-0', fsid: h.blk['dm-0'].fs, type: 'xfs', opts: 'rw' }, { mp: '/boot', src: '/dev/' + bootDev, dev: bootDev, fsid: h.blk[bootDev].fs, type: 'xfs', opts: 'rw' }] });
  try { return fn(); } finally { h.rt = saved; }
}
function grubMenu(h, W) { return bootView(h, W, () => ({ entries: blsEntries(h, W), timeout: grubCfgTimeout(h, W) })); }
function cmdlineOf(h, W, extra) {
  const e = bootView(h, W, () => blsEntries(h, W))[0];
  let opts = (e ? e.kv.options : 'root=/dev/mapper/rhel-root ro').replace(/\s*\$tuned_params/, '').trim();
  if (extra != null) opts = extra;
  return { image: `BOOT_IMAGE=(hd0,gpt2)/vmlinuz-${e ? e.kv.version : KVER}`, opts };
}
function wantedUnits(h, W, target, seen) {
  seen = seen || new Set();
  if (seen.has(target)) return [];
  seen.add(target);
  const out = [];
  const u = findUnit(h, W, target);
  if (!u || u.masked) return out;
  const deps = [];
  for (const k of ['Requires', 'Wants']) for (const v of ((u.S && u.S.Unit && u.S.Unit[k]) || [])) deps.push(...v.split(/\s+/).filter(Boolean));
  const P = rootCtx(W, h);
  for (const d of ['/usr/lib/systemd/system', '/etc/systemd/system']) for (const suffix of ['.wants', '.requires']) { try { for (const n of listDir(P, `${d}/${target}${suffix}`).names) deps.push(n); } catch (e) { /* none */ } }
  for (const d of deps) { if (seen.has(d)) continue; if (/\.target$/.test(d)) out.push(...wantedUnits(h, W, d, seen)); else { seen.add(d); out.push(d); } }
  out.push(target);
  return out;
}
async function bootHost(W, h, o) {
  o = o || {};
  freeRuntime(W, h);
  attachWorld(W);
  const ext = cmdlineOf(h, W, o.cmdline);
  const rootDev = 'dm-0';
  const rootFs = h.blk[rootDev].fs;
  h.rt = { up: true, mounts: [{ mp: '/', src: '/dev/mapper/rhel-root', dev: rootDev, fsid: rootFs, type: 'xfs', opts: `rw,relatime,${FSOPTS.xfs}`, ro: false }], swaps: [], active: {}, failed: {}, procs: [], nextPid: 600 + Math.floor(RAND() * 200), hostname: 'localhost', bootId: hex(32), bootAt: now(), selinux: 'Enforcing', bools: {}, ports: {}, journal: [], auditSeq: 1, nmSeq: 1, ifaces: [], cmdline: `${ext.image} ${ext.opts}`, tmpIno: [], exports: [], daemonReload: now() };
  const args = ext.opts.split(/\s+/);
  const P = rootCtx(W, h);
  // kernel / SELinux
  const selCfg = ((rdlines(P, '/etc/selinux/config').find((l) => /^SELINUX=/.test(l)) || 'SELINUX=enforcing').split('=')[1] || '').trim().toLowerCase();
  h.rt.selinux = selCfg === 'disabled' ? 'Disabled' : selCfg === 'permissive' ? 'Permissive' : 'Enforcing';
  if (args.includes('selinux=0')) h.rt.selinux = 'Disabled';
  if (args.includes('enforcing=0') && h.rt.selinux !== 'Disabled') h.rt.selinux = 'Permissive';
  const k = (m, prio) => jrn(h, 'kernel', m, { prio: prio == null ? 6 : prio, fac: 'kern' });
  k(`Linux version ${h.kernel} (mockbuild@x86-64-01.build.eng.rdu2.redhat.com) (gcc (GCC) 14.2.1 20250110 (Red Hat 14.2.1-7), GNU ld version 2.41-53.el10) #1 SMP PREEMPT_DYNAMIC`, 5);
  k(`Command line: ${h.rt.cmdline}`);
  k('x86/fpu: Supporting XSAVE feature 0x001: \'x87 floating point registers\'');
  k(`SELinux:  Initializing.`);
  // runtime filesystems
  const pr = mkProc(W, h);
  h.rt.tmpIno.push(pr.proc, pr.sys, pr.run);
  const devId = ensureDevNodes(W, h);
  h.rt.mounts.push({ mp: '/proc', src: 'proc', rootId: pr.proc, type: 'proc', opts: 'rw,nosuid,nodev,noexec,relatime' }, { mp: '/sys', src: 'sysfs', rootId: pr.sys, type: 'sysfs', opts: 'rw,nosuid,nodev,noexec,relatime,seclabel' }, { mp: '/dev', src: 'devtmpfs', rootId: devId, type: 'devtmpfs', opts: 'rw,nosuid,seclabel,size=4096k,nr_inodes=465327,mode=755,inode64' }, { mp: '/run', src: 'tmpfs', rootId: pr.run, type: 'tmpfs', opts: 'rw,nosuid,nodev,seclabel,size=747024k,nr_inodes=819200,mode=755,inode64' });
  syncDev(h, W);
  // autorelabel
  if (tryResolve(P, '/.autorelabel') && h.rt.selinux !== 'Disabled') {
    k('*** Warning -- SELinux targeted policy relabel is required.', 4);
    k('*** Relabeling could take a very long time, depending on file', 4);
    k('*** system size and speed of hard drives.', 4);
    const c = { h, W, P };
    // mount /boot so it is relabeled too
    const bt = parseFstab(P).find((e) => e.mp === '/boot');
    if (bt) doMount(c, bt.spec, '/boot', bt.type, bt.opts);
    relabel(c, '/', { R: true, F: true });
    try { unlinkNode(P, '/.autorelabel'); } catch (e) { /* ignore */ }
    h.rt.relabelled = true;
    h.rt.mounts = h.rt.mounts.filter((m) => m.mp !== '/boot');
    if (o.onRelabel) await o.onRelabel();
  }
  const hn = (rdlines(P, '/etc/hostname')[0] || '').trim();
  h.rt.hostname = hn || 'localhost';
  journaldStart(h, W);
  h.rt.active['systemd-journald.service'] = { since: now(), sub: 'running', pid: 400 };
  addProc(h, '/usr/lib/systemd/systemd --switched-root --system --deserialize=43 rhgb', { pid: 1, ppid: 0, unit: null });
  h.rt.procs[0].pid = 1;
  addProc(h, '/usr/lib/systemd/systemd-journald', { unit: 'systemd-journald.service', ppid: 1 });
  addProc(h, '/usr/lib/systemd/systemd-udevd', { unit: 'systemd-udevd.service', ppid: 1 });
  for (const kt of ['[kthreadd]', '[rcu_gp]', '[kworker/0:0-events]', '[ksoftirqd/0]', '[xfsaild/dm-0]']) addProc(h, kt, { ppid: 2, stat: 'S', mem: 0 });
  // fstab
  const c = { h, W, P, sh: null };
  const emergencies = [];
  const fst = parseFstab(P);
  for (const e of fst) {
    const ol = optsList(e.opts);
    if (e.mp === '/' || e.type === 'swap' || ol.includes('noauto')) continue;
    if (/^[^:/]+:\//.test(e.spec) || ol.includes('_netdev') || e.type === 'nfs' || e.type === 'nfs4') continue;
    if (!e.mp.startsWith('/')) { emergencies.push(`${e.mp}: invalid mount point in /etc/fstab line ${e.line}`); continue; }
    const r = tryResolve(P, e.mp, true);
    if (!r) { if (!ol.includes('nofail')) { try { mkdirP(P, e.mp, 0o755, true); } catch (er) { /* ignore */ } } }
    const err = doMount(c, e.spec, e.mp, e.type === 'auto' ? null : e.type, e.opts);
    const unitn = e.mp.replace(/^\//, '').replace(/\//g, '-') + '.mount';
    if (err) {
      jrn(h, 'systemd', `${err.split('\n')[0]}`, { pid: 1, prio: 3 });
      if (!ol.includes('nofail')) { emergencies.push(`Failed to mount ${e.mp} (${unitn || '-.mount'}): ${err.split('\n')[0]}`); jrn(h, 'systemd', `Dependency failed for local-fs.target - Local File Systems.`, { pid: 1, prio: 3 }); }
    } else jrn(h, 'systemd', `Mounted ${e.mp} (${unitn}).`, { pid: 1 });
  }
  for (const e of fst) {
    if (e.type !== 'swap') continue;
    const n = findDev(c, e.spec);
    const fs = n && fsOfDev(h, W, n);
    if (!n || !fs || fs.type !== 'swap') { jrn(h, 'systemd', `Timed out waiting for device ${e.spec}.`, { pid: 1, prio: 3 }); if (!optsList(e.opts).includes('nofail')) emergencies.push(`Timed out waiting for device ${e.spec} (swap).`); continue; }
    if (!h.rt.swaps.some((s) => s.dev === n)) h.rt.swaps.push({ dev: n, prio: -(h.rt.swaps.length + 2) });
  }
  h.rt.mounts.push({ mp: '/dev/shm', src: 'tmpfs', rootId: resolve(P, '/dev/shm').id, type: 'tmpfs', opts: 'rw,nosuid,nodev,seclabel,inode64' });
  if (emergencies.length) {
    h.rt.emergency = emergencies;
    for (const m of emergencies) jrn(h, 'systemd', m, { pid: 1, prio: 3 });
    jrn(h, 'systemd', 'Starting emergency.service - Emergency Shell...', { pid: 1 });
    return h;
  }
  // network & services
  const target = o.target || defaultTarget(h, W);
  h.rt.curTarget = target;
  const want = wantedUnits(h, W, target);
  const order = (u) => (u === 'NetworkManager.service' ? 0 : u === 'firewalld.service' ? 1 : u === 'auditd.service' ? 2 : u === 'rsyslog.service' ? 3 : /\.target$/.test(u) ? 9 : 5);
  const units = [...new Set(STATIC.concat(want))].filter((u) => u !== 'systemd-journald.service').sort((a, b) => order(a) - order(b));
  let netDone = false;
  for (const u of units) {
    if (u === 'NetworkManager.service' || (!netDone && order(u) > 0)) {
      if (!netDone) { netDone = true; if (want.includes('NetworkManager.service') && unitEnabledState(h, W, 'NetworkManager.service') !== 'masked') { netBoot(h, W); } else { h.rt.ifaces = [{ name: 'lo', mac: '00:00:00:00:00:00', v4: ['127.0.0.1/8'], v6: ['::1/128'], con: 'lo' }, { name: 'enp0s1', mac: h.mac, v4: [], v6: [], ll6: h.ll6, con: null, state: 'DOWN' }]; writeResolv(h, W); } }
      if (u !== 'NetworkManager.service') { /* fallthrough to start u */ } else { await startUnit(h, W, u); continue; }
    }
    if (u === 'remote-fs.target') {
      for (const e of fst) {
        const ol = optsList(e.opts);
        if (ol.includes('noauto') || e.type === 'swap') continue;
        if (!(/^[^:/]+:\//.test(e.spec) || ol.includes('_netdev') || e.type === 'nfs' || e.type === 'nfs4')) continue;
        if (!tryResolve(P, e.mp, true)) continue;
        const err = doMount(c, e.spec, e.mp, e.type, e.opts);
        if (err) jrn(h, 'systemd', `Failed to mount ${e.mp}: ${err.split('\n')[0]}`, { pid: 1, prio: 3 });
      }
    }
    await startUnit(h, W, u);
  }
  addProc(h, '/usr/lib/systemd/systemd-logind', { unit: 'systemd-logind.service' });
  addProc(h, '/sbin/agetty -o -- \\u --noreset --noclear - linux', { tty: 'tty1', unit: 'getty@tty1.service' });
  jrn(h, 'systemd', `Reached target ${target} - ${target === 'graphical.target' ? 'Graphical Interface' : 'Multi-User System'}.`, { pid: 1 });
  jrn(h, 'systemd', `Startup finished in 1.402s (kernel) + 2.981s (initrd) + 8.212s (userspace) = 12.597s.`, { pid: 1 });
  return h;
}
function shutdownHost(W, h) {
  if (!h.rt || !h.rt.up) return;
  jrn(h, 'systemd', 'Stopping session-1.scope - Session 1 of User root...', { pid: 1 });
  for (const u of Object.keys(h.rt.active)) if (SVCB[u] && SVCB[u].stop) { try { SVCB[u].stop(h, W); } catch (e) { /* ignore */ } }
  jrn(h, 'systemd', 'Reached target shutdown.target - System Shutdown.', { pid: 1 });
  jrn(h, 'systemd-shutdown', 'Syncing filesystems and block devices.', { pid: 1 });
  freeRuntime(W, h);
  h.rt = { up: false, mounts: [], swaps: [], ifaces: [], active: {}, failed: {}, procs: [], journal: [], bools: {}, selinux: 'Enforcing', hostname: h.name };
}

// ---------- initramfs (rd.break) ----------
function initrdBoot(W, h, extraOpts) {
  freeRuntime(W, h);
  attachWorld(W);
  const ext = cmdlineOf(h, W, extraOpts);
  const root = mkino(W, 'd', 0o755, 0, 0, { c: 'unlabeled_t' });
  h.rt = { up: true, initrd: true, initrdRoot: root, mounts: [{ mp: '/', src: 'rootfs', rootId: root, type: 'rootfs', opts: 'rw' }], swaps: [], active: {}, failed: {}, procs: [], nextPid: 300, hostname: 'localhost', bootId: hex(32), bootAt: now(), selinux: 'Disabled', noSelinux: true, bools: {}, ports: {}, journal: [], ifaces: [{ name: 'lo', mac: '00:00:00:00:00:00', v4: ['127.0.0.1/8'], v6: [], con: null }], cmdline: `${ext.image} ${ext.opts}`, tmpIno: [], auditSeq: 1, nmSeq: 1 };
  const P = rootCtx(W, h);
  for (const d of ['bin', 'sbin', 'usr', 'usr/bin', 'usr/sbin', 'etc', 'dev', 'proc', 'sys', 'run', 'sysroot', 'tmp', 'root', 'var', 'lib']) mkdirP(P, '/' + d, 0o755, true);
  const tools = ['bash', 'sh', 'mount', 'umount', 'chroot', 'ls', 'cat', 'echo', 'mkdir', 'touch', 'rm', 'cp', 'mv', 'vi', 'grep', 'sed', 'journalctl', 'systemctl', 'reboot', 'poweroff', 'lsblk', 'blkid', 'findmnt', 'lvm', 'lvs', 'vgs', 'pvs', 'ln', 'sleep', 'head', 'tail', 'less', 'dmesg', 'chmod', 'chown', 'stat', 'true', 'false', 'test', '[', 'env', 'id', 'mkfs.xfs', 'xfs_repair', 'e2fsck', 'fsck', 'kill', 'ps'];
  for (const t of tools) createNode(P, '/usr/bin/' + t, 'f', 0o755, { d: STUB + t + '\n' }, { noUmask: true });
  writeFile(P, '/etc/os-release', FILES['/etc/os-release'].replace('PRETTY_NAME="', 'PRETTY_NAME="Initramfs: '));
  writeFile(P, '/etc/passwd', 'root:x:0:0::/root:/bin/sh\n'); writeFile(P, '/etc/group', 'root:x:0:\n');
  const pr = mkProc(W, h); h.rt.tmpIno.push(pr.proc, pr.sys, pr.run);
  const devId = ensureDevNodes(W, h);
  h.rt.mounts.push({ mp: '/proc', src: 'proc', rootId: pr.proc, type: 'proc', opts: 'rw,nosuid,nodev,noexec,relatime' }, { mp: '/sys', src: 'sysfs', rootId: pr.sys, type: 'sysfs', opts: 'rw,nosuid,nodev,noexec,relatime' }, { mp: '/run', src: 'tmpfs', rootId: pr.run, type: 'tmpfs', opts: 'rw,nosuid,nodev,mode=755' });
  void devId;
  syncDev(h, W);
  const dev = resolve(P, '/dev'); void dev;
  h.rt.mounts.push({ mp: '/sysroot', src: '/dev/mapper/rhel-root', dev: 'dm-0', fsid: h.blk['dm-0'].fs, type: 'xfs', ro: true, opts: `ro,relatime,attr2,inode64,logbufs=8,logbsize=32k,noquota` });
  jrn(h, 'kernel', `Command line: ${h.rt.cmdline}`, { fac: 'kern' });
  jrn(h, 'dracut-pre-pivot', 'Breakpoint: pre-pivot', {});
  return h;
}
cmd('chroot', async (c) => {
  const a = c.args.slice(1);
  if (!a.length) return c.fail("chroot: missing operand\nTry 'chroot --help' for more information.", 125);
  if (c.P.uid !== 0) return c.fail(`chroot: cannot change root directory to '${a[0]}': Operation not permitted`, 125);
  const r = tryResolve(c.P, a[0], true);
  if (!r || r.n.t !== 'd') return c.fail(`chroot: cannot change root directory to '${a[0]}': No such file or directory`, 125);
  const real = r.real;
  const P2 = Object.assign({}, c.P, { root: (c.P.root && c.P.root !== '/' ? c.P.root : '') + (real === '/' ? '' : real), cwd: '/' });
  if (!tryResolve(P2, '/usr/bin/bash') && !tryResolve(P2, '/bin/sh')) return c.fail(`chroot: failed to run command '/bin/bash': No such file or directory`, 127);
  const sh = newShell(P2, c.term, { interactive: !a[1], home: '/root', shlvl: 2 });
  sh.io = c.io;
  sh.vars.set('PS1', 'sh-5.2# ');
  sh.chroot = true;
  if (a[1]) { try { return await shellRun(sh, a.slice(1).map((x) => (/[\s'"$]/.test(x) ? `'${x.replace(/'/g, "'\\''")}'` : x)).join(' '), c.io); } catch (e) { if (e instanceof ExitSig) return e.code; throw e; } }
  return SIMHOOKS.repl(sh, c.term, { nested: true, ps1: 'sh-5.2# ' });
});
cmd('bash sh', async (c) => {
  const a = c.args.slice(1);
  let i = 0; let login = false; let cmdStr = null;
  for (; i < a.length && a[i].startsWith('-'); i++) { if (a[i] === '-c') { cmdStr = a[++i]; i++; break; } if (a[i] === '-l' || a[i] === '--login') login = true; else if (a[i] === '--') { i++; break; } }
  const rest = a.slice(i);
  if (cmdStr != null) {
    const child = newShell(Object.assign({}, c.P), c.term, { argv0: rest[0] || c.prog, env: envOf(c.sh) });
    child.args = rest.slice(1); child.io = c.io;
    if (login) await SIMHOOKS.sourceProfile(child, true);
    try { return await runSource(child, cmdStr, c.io); } catch (e) { if (e instanceof ExitSig) return e.code; throw e; }
  }
  if (rest.length) {
    let text; try { text = readFile(c.P, rest[0]); } catch (e) { return c.fail(`${c.prog}: ${rest[0]}: ${errmsg(e)}`, 127); }
    return runScriptText(c.sh, text, rest[0], rest.slice(1), c.io);
  }
  if (c.term && c.stdin.isTTY) {
    const child = newShell(Object.assign({}, c.P), c.term, { interactive: true, env: envOf(c.sh), shlvl: (+getVar(c.sh, 'SHLVL') || 1) + 1, hist: c.sh.hist });
    if (c.sh.chroot) { child.chroot = true; child.vars.set('PS1', getVar(c.sh, 'PS1')); }
    else await SIMHOOKS.sourceProfile(child, login);
    return SIMHOOKS.repl(child, c.term, { nested: true });
  }
  const text = await c.stdin.readAll();
  return runScriptText(c.sh, text, c.prog, [], c.io);
});
cmd('vi vim view nano vimdiff', async (c) => {
  const plus = c.args.slice(1).find((x) => /^\+/.test(x));
  const vopt = {};
  if (plus) { if (plus === '+') vopt.line = '$'; else if (/^\+\d+$/.test(plus)) vopt.line = +plus.slice(1); else if (/^\+\//.test(plus)) vopt.search = plus.slice(2); }
  if (c.args.includes('-R')) vopt.readonly = true;
  if (c.args.includes('--version')) { c.out('VIM - Vi IMproved 9.1 (2024 Jan 02, compiled Jan 01 2025 00:00:00)\nIncluded patches: 1-1066\nModified by <bugzilla@redhat.com>\n'); return 0; }
  const files = c.args.slice(1).filter((x) => !x.startsWith('-') && !x.startsWith('+'));
  if (!c.term || !c.term.edit) return c.fail(`${c.prog}: editors need the browser lab terminal`);
  const f = files[0];
  if (!f) { await c.term.edit(null, '', c.prog === 'nano' ? 'nano' : 'vi'); return 0; }
  let cur = '';
  let exists = false;
  const r0 = tryResolve(c.P, f, true);
  if (r0) { if (r0.n.t === 'd') { c.err(`"${f}" is a directory\n`); return 1; } try { cur = readFile(c.P, f); exists = true; } catch (e) { return c.fail(`"${f}" [Permission Denied]`); } }
  const ro = c.prog === 'view' || vopt.readonly || (r0 && !canAccess(c.P, r0.n, 2, r0.real));
  const res = await c.term.edit(f, cur, c.prog === 'nano' ? 'nano' : 'vi', Object.assign(vopt, {
    readonly: ro, isNew: !exists, cwd: c.P.cwd,
    save: (text) => { try { writeFile(c.P, f, text); return null; } catch (e) { return errmsg(e); } },
    saveAs: (fn, text, bang) => { const ex = tryResolve(c.P, fn, true); if (ex && ex.n.t === 'd') return { error: `E502: "${fn}" is a directory` }; if (ex && !bang) return { error: 'E13: File exists (add ! to override)' }; try { writeFile(c.P, fn, text); return { isNew: !ex }; } catch (e) { return { error: `"${fn}" E212: Can't open file for writing` }; } },
    read: (fn) => { try { const r = tryResolve(c.P, fn, true); if (!r || r.n.t !== 'f') return { error: `E484: Can't open file ${fn}` }; return { text: readFile(c.P, fn) }; } catch (e) { return { error: `E484: Can't open file ${fn}` }; } },
    complete: (w) => { try { const dir = w.includes('/') ? w.slice(0, w.lastIndexOf('/') + 1) : ''; const r = resolve(c.P, dir || '.', true); return Object.keys(r.n.k).filter((n) => n.startsWith(w.slice(dir.length)) && (!n.startsWith('.') || w.slice(dir.length).startsWith('.'))).sort().map((n) => { const ch = childNode(c.P, r, n); return dir + n + (ch && ch.n && ch.n.t === 'd' ? '/' : ''); }); } catch (e) { return []; } },
  }));
  void res;
  return 0;
});

// ---------- shells ----------
SIMHOOKS.sourceProfile = async (sh, login) => {
  const io = { stdin: new StrReader(''), stdout: new NullWriter(), stderr: new NullWriter() };
  const src = async (p) => { const r = tryResolve(sh.P, p, true); if (!r || r.n.t !== 'f') return; let t; try { t = readFile(sh.P, p); } catch (e) { return; } try { await runSource(sh, t, io); } catch (e) { if (e instanceof ExitSig || e instanceof ReturnSig) return; if (e instanceof PowerSig) throw e; } };
  const home = getVar(sh, 'HOME') || '/';
  if (login) { await src('/etc/profile'); for (const f of ['.bash_profile', '.bash_login', '.profile']) { if (tryResolve(sh.P, `${home}/${f}`)) { await src(`${home}/${f}`); break; } } }
  else if (sh.interactive) { await src(`${home}/.bashrc`); }
  sh.status = 0;
};
function promptOf(sh) {
  let ps = getVar(sh, 'PS1');
  if (ps == null) ps = '[\\u@\\h \\W]\\$ ';
  const P = sh.P; const home = getVar(sh, 'HOME') || '/';
  const cwd = P.cwd || '/';
  const W2 = cwd === home ? '~' : cwd === '/' ? '/' : basename(cwd);
  const wfull = cwd === home ? '~' : cwd.startsWith(home + '/') ? '~' + cwd.slice(home.length) : cwd;
  return ps.replace(/\\(.)/g, (m, ch) => ({ u: P.user, h: P.h.rt.hostname.split('.')[0], H: P.h.rt.hostname, W: W2, w: wfull, $: P.uid === 0 ? '#' : '$', n: '\n', s: 'bash', v: '5.2', '\\': '\\', t: strftime('%H:%M:%S', now(), tzOf(P.h, P)), d: strftime('%a %b %d', now(), tzOf(P.h, P)), '[': '', ']': '', e: '\x1b' }[ch] ?? m));
}
SIMHOOKS.repl = async (sh, term, o) => {
  o = o || {};
  const io = { stdin: new TTYReader(term), stdout: new TTYWriter(term), stderr: new TTYWriter(term) };
  sh.io = io; sh.term = term; sh.interactive = true;
  if (o.ps1) sh.vars.set('PS1', o.ps1);
  for (;;) {
    if (!sh.P.h.rt.up) return 0;
    let src = await term.readLine(promptOf(sh), { echo: true, history: sh.hist, complete: (line, pos) => complete(sh, line, pos) });
    if (src === null) { term.write(sh.login ? 'logout\n' : 'exit\n'); return sh.status; }
    if (src === '\x03') continue;
    while (!isComplete(src)) {
      const more = await term.readLine('> ', { echo: true });
      if (more === null) { term.write('bash: syntax error: unexpected end of file\n'); src = null; break; }
      src += '\n' + more;
    }
    if (src == null) continue;
    if (src.trim()) {
      const hist = sh.hist;
      const t = src.trim();
      void t;
      const hx = histExpand(src, hist);
      if (hx.error) { term.write(hx.error + '\n'); continue; }
      if (hx.changed) { src = hx.line; term.write(src + '\n'); }
      if (hist[hist.length - 1] !== src) hist.push(src);
      if (hist.length > 1000) hist.shift();
      if (hx.print) continue;
    }
    try { await shellRun(sh, src, io); }
    catch (e) {
      if (e instanceof ExitSig) { if (sh.login) term.write('logout\n'); return e.code; }
      if (e instanceof PowerSig) throw e;
      term.write(`bash: internal error: ${e && e.message ? e.message : e}\n`);
      if (typeof console !== 'undefined') console.error(e);
    }
    if (term.afterCommand) term.afterCommand();
  }
};
// Interactive history expansion: !! !n !-n !str !?str? with word designators (!$ !^ !* !:n !:n-m)
// and modifiers (:h :t :r :e :p :s/a/b/ :gs/a/b/), plus ^old^new quick substitution.
function histWords(line) {
  const out = []; let cur = ''; let q = null; let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { cur += ch; if (ch === q) q = null; else if (ch === '\\' && q === '"' && i + 1 < line.length) cur += line[++i]; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; has = true; continue; }
    if (ch === '\\' && i + 1 < line.length) { cur += ch + line[++i]; has = true; continue; }
    if (/\s/.test(ch)) { if (has) { out.push(cur); cur = ''; has = false; } continue; }
    if (/[|&;<>()]/.test(ch)) { if (has) { out.push(cur); cur = ''; has = false; } let op = ch; while (i + 1 < line.length && /[|&;<>]/.test(line[i + 1]) && op.length < 2) op += line[++i]; out.push(op); continue; }
    cur += ch; has = true;
  }
  if (has) out.push(cur);
  return out;
}
function histExpand(line, hist) {
  let m;
  if ((m = /^\^([^^]*)\^([^^]*)\^?(.*)$/.exec(line))) {
    const prev = hist[hist.length - 1];
    if (!prev || !m[1] || !prev.includes(m[1])) return { error: `bash: :s^${m[1]}^${m[2]}^: substitution failed` };
    return { line: prev.replace(m[1], m[2]) + m[3], changed: true };
  }
  let out = ''; let changed = false; let print = false; let q = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) { out += ch + line[++i]; continue; }
    if (ch === "'" && q !== '"') { q = q === "'" ? null : "'"; out += ch; continue; }
    if (ch === '"' && q !== "'") { q = q === '"' ? null : '"'; out += ch; continue; }
    if (ch !== '!' || q === "'") { out += ch; continue; }
    const nx = line[i + 1];
    const pv = line[i - 1];
    if (nx === undefined || /[\s=(]/.test(nx) || (q === '"' && nx === '"') || pv === '$' || pv === '{' || pv === '[') { out += ch; continue; }
    let j = i + 1; let ev = null;
    if (nx === '!') { ev = hist.length - 1; j = i + 2; }
    else if (/\d/.test(nx)) { const d = /^\d+/.exec(line.slice(j))[0]; ev = +d - 1; j += d.length; }
    else if (nx === '-' && /\d/.test(line[j + 1] || '')) { const d = /^\d+/.exec(line.slice(j + 1))[0]; ev = hist.length - +d; j += 1 + d.length; }
    else if (nx === '?') { const e2 = line.indexOf('?', j + 1); const str = line.slice(j + 1, e2 < 0 ? undefined : e2); j = e2 < 0 ? line.length : e2 + 1; for (let k = hist.length - 1; k >= 0; k--) if (hist[k].includes(str)) { ev = k; break; } if (ev == null) return { error: `bash: !?${str}: event not found` }; }
    else if ('$^*:'.includes(nx)) { ev = hist.length - 1; j = i + 1; }
    else { const m2 = /^[^\s:;&|<>()"'`]+/.exec(line.slice(j)); if (!m2) { out += ch; continue; } const str = m2[0]; j += str.length; for (let k = hist.length - 1; k >= 0; k--) if (hist[k].startsWith(str)) { ev = k; break; } if (ev == null) return { error: `bash: !${str}: event not found` }; }
    if (ev == null || ev < 0 || ev >= hist.length) return { error: `bash: ${line.slice(i, j) || '!'}: event not found` };
    let text = hist[ev];
    let colon = false;
    if (line[j] === ':' && /[\d^$*-]/.test(line[j + 1] || '')) { j++; colon = true; }
    const wm = /^(\^|\$|\*|\d+-\d+|\d+-|\d+\*|-\d+|\d+)/.exec(line.slice(j));
    if (wm && (colon || '^$*'.includes(line[j]))) {
      const wd = wm[1]; j += wd.length;
      const words = histWords(text); const last = words.length - 1;
      const idx = (x) => (x === '^' ? 1 : x === '$' ? last : +x);
      let sel;
      if (wd === '*') sel = words.slice(1);
      else if (/^\d+\*$/.test(wd)) sel = words.slice(+wd.slice(0, -1));
      else if (/^\d+-$/.test(wd)) sel = words.slice(+wd.slice(0, -1), last);
      else if (/^-\d+$/.test(wd)) sel = words.slice(0, +wd.slice(1) + 1);
      else if (/^\d+-\d+$/.test(wd)) { const [a, b] = wd.split('-').map(Number); sel = words.slice(a, b + 1); }
      else { const k = idx(wd); if (k > last || k < 0) return { error: `bash: ${line.slice(i, j)}: bad word specifier` }; sel = [words[k]]; }
      text = sel.join(' ');
    }
    let mm;
    while ((mm = /^:([htrep]|g?s([^\w\s])((?:\\.|.)*?)\2((?:\\.|.)*?)(?:\2|$))/.exec(line.slice(j)))) {
      const mod = mm[1];
      if (mod === 'h') text = text.includes('/') ? text.replace(/\/[^/]*$/, '') || '/' : text;
      else if (mod === 't') text = text.replace(/^.*\//, '');
      else if (mod === 'r') text = text.replace(/\.[^./]*$/, '');
      else if (mod === 'e') { const e3 = /\.[^./]*$/.exec(text); text = e3 ? e3[0] : ''; }
      else if (mod === 'p') print = true;
      else { const from = mm[3], to = mm[4]; if (!from || !text.includes(from)) return { error: `bash: :s${mm[2]}${from}${mm[2]}${to}: substitution failed` }; text = mod[0] === 'g' ? text.split(from).join(to.replace(/&/g, from)) : text.replace(from, () => to.replace(/&/g, from)); }
      j += mm[0].length;
    }
    out += text; changed = true; i = j - 1;
  }
  return { line: out, changed, print };
}
// Programmable completion like bash-completion on RHEL: subcommands, units, services, packages, users...
const SYSTEMCTL_VERBS = ['add-requires', 'add-wants', 'cancel', 'cat', 'daemon-reexec', 'daemon-reload', 'default', 'disable', 'edit', 'emergency', 'enable', 'get-default', 'halt', 'help', 'hibernate', 'is-active', 'is-enabled', 'is-failed', 'is-system-running', 'isolate', 'kill', 'list-dependencies', 'list-jobs', 'list-sockets', 'list-timers', 'list-unit-files', 'list-units', 'mask', 'poweroff', 'preset', 'reboot', 'reenable', 'reload', 'reload-or-restart', 'rescue', 'reset-failed', 'restart', 'revert', 'set-default', 'set-property', 'show', 'show-environment', 'start', 'status', 'stop', 'suspend', 'try-restart', 'unmask'];
const FWCMD_OPTS = ['--add-forward-port=', '--add-interface=', '--add-masquerade', '--add-port=', '--add-rich-rule=', '--add-service=', '--add-source=', '--change-interface=', '--complete-reload', '--delete-zone=', '--get-active-zones', '--get-default-zone', '--get-services', '--get-zones', '--help', '--info-service=', '--info-zone=', '--list-all', '--list-all-zones', '--list-interfaces', '--list-ports', '--list-rich-rules', '--list-services', '--list-sources', '--new-zone=', '--permanent', '--query-port=', '--query-service=', '--reload', '--remove-interface=', '--remove-masquerade', '--remove-port=', '--remove-rich-rule=', '--remove-service=', '--remove-source=', '--runtime-to-permanent', '--set-default-zone=', '--state', '--version', '--zone='];
const DNF_VERBS = ['autoremove', 'check-update', 'clean', 'config-manager', 'distro-sync', 'downgrade', 'group', 'history', 'info', 'install', 'list', 'makecache', 'mark', 'module', 'provides', 'reinstall', 'remove', 'repoinfo', 'repolist', 'repoquery', 'search', 'swap', 'upgrade'];
function progComplete(sh, cmd, args, word) {
  const P = sh.P;
  const pos = args.filter((a) => !a.startsWith('-'));
  const prev = args[args.length - 1];
  const users = () => getPasswd(P).map((u) => u.name);
  const groups = () => getGroup(P).map((g) => g.name);
  const units = () => { const out = new Set(); for (const d of ['/usr/lib/systemd/system', '/etc/systemd/system']) { try { for (const n of listDir(P, d).names) if (/\.(service|timer|target|socket|mount|path|automount|swap)$/.test(n) && !n.includes('@.')) out.add(n); } catch (e) { /* none */ } } return [...out]; };
  switch (cmd) {
    case 'systemctl': {
      if (word.startsWith('-')) return ['--all', '--failed', '--force', '--global', '--no-pager', '--now', '--state=', '--type=', '--user', '-l', '--full'];
      if (!pos.length) return SYSTEMCTL_VERBS;
      if (/^(set-default|isolate)$/.test(pos[0])) return units().filter((u) => u.endsWith('.target'));
      if (/^(daemon-reload|get-default|list-|poweroff|reboot|halt|default|rescue|emergency)/.test(pos[0])) return [];
      return units();
    }
    case 'journalctl': if (prev === '-u' || prev === '--unit') return units(); if (prev === '-p' || prev === '--priority') return ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug']; if (word.startsWith('-')) return ['--boot', '--follow', '--list-boots', '--no-pager', '--priority=', '--since=', '--unit=', '--until=', '-b', '-e', '-f', '-n', '-p', '-u', '-x']; return null;
    case 'firewall-cmd': {
      const m = /^(--(?:add|remove|query|info)-service=)(.*)$/.exec(word); if (m) return Object.keys(FWSVC).sort().map((x) => m[1] + x);
      const z = /^(--(?:zone|set-default-zone|info-zone|delete-zone)=)(.*)$/.exec(word); if (z) return FWZONES.map((x) => z[1] + x);
      return FWCMD_OPTS;
    }
    case 'dnf': case 'yum': {
      if (word.startsWith('-')) return ['--assumeyes', '--disablerepo=', '--enablerepo=', '--help', '--nogpgcheck', '--refresh', '-y'];
      if (!pos.length) return DNF_VERBS;
      if (/^(install|info|reinstall|provides|search)$/.test(pos[0])) return Object.keys(PKGS);
      if (/^(remove|erase|upgrade|update|downgrade)$/.test(pos[0])) return Object.keys(P.h.pkgs || {});
      if (pos[0] === 'group') return pos.length === 1 ? ['info', 'install', 'list', 'remove', 'upgrade'] : [];
      if (pos[0] === 'config-manager') return ['--add-repo', '--set-disabled', '--set-enabled', 'addrepo', 'setopt'];
      return [];
    }
    case 'rpm': if (args.some((a) => /^-q/.test(a) && !/f/.test(a))) return Object.keys(P.h.pkgs || {}); return null;
    case 'nmcli': {
      const objs = ['agent', 'connection', 'device', 'general', 'help', 'monitor', 'networking', 'radio'];
      if (!pos.length) return word.startsWith('-') ? ['--ask', '--fields', '--pretty', '--show-secrets', '--terse', '-f', '-p', '-t'] : objs;
      const o = objs.find((x) => x.startsWith(pos[0])) || pos[0];
      if (o === 'connection') {
        if (pos.length === 1) return ['add', 'clone', 'delete', 'down', 'edit', 'export', 'import', 'load', 'migrate', 'modify', 'monitor', 'reload', 'show', 'up'];
        if (pos.length === 2 && /^(up|down|modify|mod|delete|del|show|s|clone|edit)$/.test(pos[1])) { try { return listDir(P, '/etc/NetworkManager/system-connections').names.filter((n) => n.endsWith('.nmconnection')).map((n) => n.replace(/\.nmconnection$/, '')); } catch (e) { return []; } }
        if (/^(modify|mod|add|a)$/.test(pos[1])) return ['autoconnect', 'con-name', 'connection.autoconnect', 'ifname', 'ipv4.addresses', 'ipv4.dns', 'ipv4.dns-search', 'ipv4.gateway', 'ipv4.method', 'ipv6.addresses', 'ipv6.gateway', 'ipv6.method', 'type', '+ipv4.addresses', '+ipv4.dns', '-ipv4.addresses'];
        return [];
      }
      if (o === 'device') return pos.length === 1 ? ['connect', 'delete', 'disconnect', 'down', 'lldp', 'modify', 'monitor', 'reapply', 'set', 'show', 'status', 'up', 'wifi'] : ['enp0s1', 'lo'];
      if (o === 'general') return pos.length === 1 ? ['hostname', 'logging', 'permissions', 'reload', 'status'] : [];
      if (o === 'networking') return pos.length === 1 ? ['connectivity', 'off', 'on'] : [];
      return [];
    }
    case 'semanage': if (!pos.length) return ['boolean', 'dontaudit', 'export', 'fcontext', 'ibendport', 'ibpkey', 'import', 'interface', 'login', 'module', 'node', 'permissive', 'port', 'user']; if (word.startsWith('-')) return ['--add', '--delete', '--list', '--modify', '--type', '-a', '-d', '-l', '-m', '-p', '-t']; if (prev === '-p' || prev === '--proto') return ['tcp', 'udp']; if (prev === '-t' || prev === '--type') return pos[0] === 'port' ? ['http_port_t', 'ssh_port_t', 'http_cache_port_t', 'mysqld_port_t'] : ['httpd_sys_content_t', 'httpd_sys_rw_content_t', 'public_content_t', 'samba_share_t', 'nfs_t', 'user_home_dir_t', 'var_log_t']; return null;
    case 'setsebool': case 'getsebool': if (word.startsWith('-')) return cmd === 'getsebool' ? ['-a'] : ['-P']; return pos.length && cmd === 'setsebool' ? ['on', 'off', '1', '0'] : Object.keys(SELPOL.bools).sort();
    case 'setenforce': return ['0', '1', 'Enforcing', 'Permissive'];
    case 'tuned-adm': if (!pos.length) return ['active', 'auto_profile', 'list', 'off', 'profile', 'profile_info', 'profile_mode', 'recommend', 'verify']; if (/^(profile|profile_info)$/.test(pos[0])) return Object.keys(TUNED_PROFILES); return [];
    case 'timedatectl': if (!pos.length) return ['list-timezones', 'set-local-rtc', 'set-ntp', 'set-time', 'set-timezone', 'show', 'status', 'timesync-status']; if (pos[0] === 'set-timezone') return Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : []; if (pos[0] === 'set-ntp' || pos[0] === 'set-local-rtc') return ['false', 'true']; return [];
    case 'hostnamectl': if (!pos.length) return ['chassis', 'deployment', 'hostname', 'icon-name', 'location', 'set-hostname', 'status']; return [];
    case 'usermod': case 'useradd': case 'chage': case 'passwd': case 'userdel': case 'id': case 'groups': case 'su': case 'lastlog': case 'runuser':
      if (/^-[a-zA-Z]*[gG]$/.test(prev || '') || prev === '--gid' || prev === '--groups') return groups();
      if (prev === '-s' || prev === '--shell') return ['/bin/bash', '/bin/sh', '/sbin/nologin', '/usr/bin/bash', '/usr/sbin/nologin'];
      if (cmd === 'useradd' || word.startsWith('-')) return null;
      return users();
    case 'groupmod': case 'groupdel': case 'gpasswd': case 'newgrp': return word.startsWith('-') ? null : groups();
    case 'crontab': if (prev === '-u') return users(); return null;
    case 'man': case 'whatis': return Object.keys(MANDB);
    case 'ssh': case 'ping': case 'tracepath': case 'host': case 'dig': case 'ssh-copy-id': case 'showmount': {
      try { const names = new Set(); for (const l of readFile(P, '/etc/hosts').split('\n')) { const f = l.replace(/#.*/, '').trim().split(/\s+/); for (const x of f.slice(1)) names.add(x); } const at = /^(.*@)/.exec(word); return [...names].map((n) => (at ? at[1] : '') + n); } catch (e) { return null; }
    }
    case 'chown': if (!pos.length && !word.includes('/')) { const i = word.indexOf(':'); return i >= 0 ? groups().map((g) => word.slice(0, i + 1) + g) : users(); } return null;
    case 'chgrp': if (!pos.length) return groups(); return null;
    case 'kill': if (word.startsWith('-')) return ['-9', '-15', '-HUP', '-KILL', '-TERM', '-l', '-s']; return null;
    default: return null;
  }
}
function complete(sh, line, pos) {
  const r = complete0(sh, line, pos);
  return r;
}
function complete0(sh, line, pos) {
  const before = line.slice(0, pos);
  const m = /(\S*)$/.exec(before);
  const word = m[1];
  const isCmd = !/\S\s+\S*$/.test(before) || /[|;&]\s*\S*$/.test(before);
  const out = new Set();
  if (isCmd && !word.includes('/')) {
    for (const k of Object.keys(BUILTINS)) if (k.startsWith(word) && !k.startsWith('__')) out.add(k);
    for (const k of Object.keys(sh.funcs)) if (k.startsWith(word)) out.add(k);
    for (const k of Object.keys(sh.aliases || {})) if (k.startsWith(word)) out.add(k);
    for (const d of (getVar(sh, 'PATH') || '').split(':')) { try { for (const n of listDir(sh.P, d).names) if (n.startsWith(word)) out.add(n); } catch (e) { /* none */ } }
    return { word, items: [...out].sort() };
  }
  if (/^\$\w*$/.test(word)) { const names = new Set(); try { for (const k of sh.vars.keys()) names.add(k); } catch (e) { /* none */ } for (const k of ['HOME', 'PATH', 'USER', 'SHELL', 'PWD', 'HOSTNAME', 'LANG', 'PS1', 'HISTSIZE', 'OLDPWD', 'EDITOR', 'UID']) names.add(k); return { word, items: [...names].map((n) => '$' + n).filter((n) => n.startsWith(word)).sort() }; }
  if (/^~[\w.-]*$/.test(word)) { try { return { word, items: getPasswd(sh.P).map((u) => '~' + u.name + '/').filter((n) => n.startsWith(word)).sort() }; } catch (e) { /* none */ } }
  {
    const toks = before.replace(/^.*[|;&]\s*/, '').replace(/^\s+/, '').split(/\s+/);
    let ci = 0; while (ci < toks.length - 1 && /^(sudo|time|nohup|watch|env|command)$/.test(toks[ci])) { ci++; while (ci < toks.length - 1 && toks[ci].startsWith('-')) ci++; }
    if (toks.length - 1 > ci) {
      let pc = null; try { pc = progComplete(sh, toks[ci], toks.slice(ci + 1, -1), word); } catch (e) { pc = null; }
      if (pc) return { word, items: [...new Set(pc)].filter((x) => x.startsWith(word)).sort() };
    }
  }
  const home = getVar(sh, 'HOME') || '/';
  let w = word.replace(/^~(?=\/|$)/, home);
  const dir = w.includes('/') ? (w.slice(0, w.lastIndexOf('/') + 1) || '/') : '';
  const base = w.slice(dir.length);
  try {
    const r = resolve(sh.P, dir || '.', true);
    for (const n of Object.keys(r.n.k).sort(collate)) {
      if (!n.startsWith(base)) continue;
      if (n.startsWith('.') && !base.startsWith('.')) continue;
      const ch = childNode(sh.P, r, n);
      const isDir = ch && ch.n && (ch.n.t === 'd' || (ch.n.t === 'l' && (() => { const t = tryResolve(sh.P, (dir || '') + n, true); return t && t.n.t === 'd'; })()));
      out.add(word.slice(0, word.length - base.length) + n + (isDir ? '/' : ''));
    }
  } catch (e) { /* none */ }
  const cmd0 = before.replace(/^.*[|;&]\s*/, '').trim().split(/\s+/)[0];
  const items = [...out];
  void cmd0;
  const dirsOnly = /^(cd|pushd|rmdir)\s/.test(before.replace(/^.*[|;&]\s*/, '').trimStart());
  return { word, items: dirsOnly ? items.filter((x) => x.endsWith('/')) : items, files: true };
}

// ---------- console session (login prompt) ----------
async function consoleLogin(W, h, term, o) {
  o = o || {};
  const P = rootCtx(W, h);
  for (;;) {
    if (!h.rt.up) return 'down';
    term.write(`\n${OSNAME}\nKernel ${h.kernel} on x86_64\n\nActivate the web console with: systemctl enable --now cockpit.socket\n\n`);
    const user = await term.readLine(`${h.rt.hostname.split('.')[0]} login: `, { echo: true });
    if (user === null) continue;
    if (user === '\x03' || !user.trim()) continue;
    const pw = await term.readLine('Password: ', { echo: false });
    if (pw === null) continue;
    const name = user.trim();
    const sp = getShadow(P).find((s) => s.name === name);
    const u = userByName(P, name);
    let ok = !!(sp && u && checkHash(sp.hash, pw));
    const shadowNode = tryResolve(P, '/etc/shadow');
    if (ok && h.rt.selinux === 'Enforcing' && shadowNode && shadowNode.n.c !== 'shadow_t') { ok = false; jrn(h, 'login', 'pam_unix(login:auth): unix_chkpwd: SELinux prevents reading /etc/shadow (wrong label). Relabel with touch /.autorelabel or restorecon.', { prio: 3, fac: 'authpriv' }); }
    if (ok) { const prob = accountProblem(P, name); if (prob) { term.write(prob + '\n'); ok = false; } }
    if (!ok) { await term.sleep(1200); term.write('Login incorrect\n'); jrn(h, 'login', `FAILED LOGIN 1 FROM tty1 FOR ${name}, Authentication failure`, { prio: 5, fac: 'authpriv' }); continue; }
    if (/nologin|false$/.test(u.shell)) { term.write('This account is currently not available.\n'); continue; }
    const last = h.lastLogin && h.lastLogin[name];
    (h.lastLogin = h.lastLogin || {})[name] = now();
    if (last) term.write(`Last login: ${strftime('%a %b %e %H:%M:%S', last, tzOf(h, P))} on tty1\n`);
    jrn(h, 'systemd-logind', `New session ${(h.sessSeq = (h.sessSeq || 0) + 1)} of user ${name}.`, { fac: 'authpriv' });
    const cred = credFor(P, name);
    const fakeC = { h, W, P, sh: { exp: new Set() }, term, io: { stdin: new TTYReader(term), stdout: new TTYWriter(term), stderr: new TTYWriter(term) }, err: (s) => term.write(s), out: (s) => term.write(s) };
    await loginShell(fakeC, cred, { login: true, h, root: '' });
    if (o.once) return 'logout';
  }
}
async function emergencyShell(W, h, term) {
  term.write(`[FAILED] Failed to mount ${(h.rt.emergency[0] || '').replace(/^Failed to mount /, '')}\n[DEPEND] Dependency failed for local-fs.target - Local File Systems.\nYou are in emergency mode. After logging in, type "journalctl -xb" to view\nsystem logs, "systemctl reboot" to reboot, or "exit"\nto continue bootup.\n`);
  const P = rootCtx(W, h);
  for (;;) {
    const pw = await term.readLine('Give root password for maintenance\n(or press Control-D to continue): ', { echo: false });
    if (pw === null) { h.rt.emergency = null; return 'continue'; }
    const sp = getShadow(P).find((s) => s.name === 'root');
    if (!sp || !checkHash(sp.hash, pw)) { term.write('Login incorrect\n\n'); continue; }
    const sh = newShell(Object.assign({}, P, { cwd: '/root' }), term, { interactive: true, home: '/root' });
    sh.login = false;
    await SIMHOOKS.sourceProfile(sh, true);
    await SIMHOOKS.repl(sh, term, {});
    return 'continue';
  }
}
async function initrdShell(W, h, term) {
  term.write(`\nGenerating "/run/initramfs/rdsosreport.txt"\n\n\nEntering emergency mode. Exit the shell to continue.\nType "journalctl" to view system logs.\nYou might want to save "/run/initramfs/rdsosreport.txt" to a USB stick or /boot\nafter mounting them and attach it to a bug report.\n\n\n`);
  const P = rootCtx(W, h);
  P.cwd = '/';
  const sh = newShell(P, term, { interactive: true, home: '/root' });
  sh.vars.set('PS1', 'switch_root:\\w# ');
  sh.vars.set('PATH', '/usr/sbin:/usr/bin:/sbin:/bin');
  await SIMHOOKS.repl(sh, term, {});
}

// ---------- prep, grading ----------
builtin('__pginstall', async (c) => { const h = c.h; for (const n of resolveDeps(c.args.slice(1))) if (!h.pkgs[n]) installPkg(h, c.W, n); return 0; });
builtin('__pwok', async (c) => { const sp = getShadow(c.P).find((s) => s.name === c.args[1]); return sp && checkHash(sp.hash, c.args[2] || '') ? 0 : 1; });
function extractFn(src, name) {
  const re = new RegExp(`^${name}\\(\\)\\s*\\{[^\\n]*\\n([\\s\\S]*?)^\\}`, 'm');
  const m = re.exec(src); return m ? `${name}() {\n${m[1]}}\n` : '';
}
async function runAs(W, h, src, o) {
  o = o || {};
  const P = rootCtx(W, h);
  P.cwd = '/root';
  const sh = newShell(P, o.term || null, { home: '/root' });
  const out = new BufWriter();
  const err = o.mergeErr === false ? new BufWriter() : out;
  let rc;
  try { rc = await shellRun(sh, src, { stdin: o.term ? new TTYReader(o.term) : new StrReader(o.stdin || ''), stdout: out, stderr: err }); }
  catch (e) { if (e instanceof ExitSig) rc = e.code; else if (e instanceof PowerSig) rc = 0; else { rc = 99; out.write(`!! ${e && e.stack || e}\n`); } }
  return { rc, out: out.s, err: err === out ? '' : err.s };
}
// tplPrep: the prep template text, after token fill; ex: parsed exam
async function prepLab(W, tplPrep, ex, log) {
  const vars = `REPO='http://10.0.10.1:8080'; D1=/dev/vdb; D2=/dev/vdc; D1P=/dev/vdb; D2P=/dev/vdc; NODE2_HOST=node2.lab.example.com\n`;
  const pkgs = 'pkgs() { __pginstall "$@"; }\n';
  const fns = extractFn(tplPrep, 'prepvg_make');
  const n2 = extractFn(tplPrep, 'node2_prep');
  const n1 = extractFn(tplPrep, 'node1_prep');
  const r2 = await runAs(W, W.hosts.node2, vars + pkgs + fns + n2 + 'node2_prep\n');
  if (log) log('node2', r2);
  const r1 = await runAs(W, W.hosts.node1, vars + pkgs + fns + n1 + 'node1_prep\n');
  if (log) log('node1', r1);
  return { node1: r1, node2: r2 };
}
function graderHelpers(tplGrader) {
  const start = tplGrader.indexOf('chk() {');
  const end = tplGrader.indexOf('HELPERS=');
  let s = tplGrader.slice(start, end);
  s = s.replace(/pwok\(\) \{[\s\S]*?\n\}\n/, 'pwok() { __pwok "$1" "$2"; }\n');
  return s;
}
async function gradeLab(W, tplGrader, ex) {
  const helpers = graderHelpers(tplGrader);
  const results = [];
  for (let i = 0; i < ex.items.length; i++) {
    const t = ex.items[i];
    const h = W.hosts[t.node];
    let pass = false; let detail = '';
    if (h && h.rt.up && !h.rt.initrd && !h.rt.emergency) {
      const r = await runAs(W, h, `${helpers}\n( ${t.check.join('\n')}\n) >/dev/null 2>&1`);
      pass = r.rc === 0; detail = r.out;
    } else detail = `${t.node} is not running normally`;
    results.push({ i, node: t.node, pts: t.pts, title: t.title, obj: t.obj, pass, detail });
  }
  const got = results.reduce((s, r) => s + (r.pass ? r.pts : 0), 0);
  const total = ex.items.reduce((s, t) => s + t.pts, 0);
  return { results, got, total, scaled: Math.round(got * 300 / total) };
}
const RHSIM_API = { newLab, attachWorld, bootHost, shutdownHost, initrdBoot, consoleLogin, emergencyShell, initrdShell, prepLab, gradeLab, runAs, PowerSig, blsEntries, grubCfgTimeout, grubDefaultCfg, cmdlineOf, grubMenu, setSeed, OSNAME, KVER, newShell, shellRun };
