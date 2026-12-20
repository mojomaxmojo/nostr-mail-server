#!/bin/sh
# Centmin Mod's CSF (csf -r) flushes every iptables/nftables table, which also
# deletes podman/netavark's chains (NETAVARK_FORWARD, NETAVARK-HOSTPORT-DNAT)
# and any rule in FORWARD. The result: no published container port works
# (SMTP on 25, the API on 127.0.0.1:3100, other Podman projects) until the
# netavark rules are restored.
#
# CSF runs this hook after loading its rules, see /usr/sbin/csf:
#   /usr/local/csf/bin/csfpost.sh or /etc/csf/csfpost.sh
# Install it:
#   install -m 700 deploy/vps/csfpost.sh /etc/csf/csfpost.sh
#
# It reloads the container firewall rules and then accepts the connections
# DNATed to the containers in FORWARD (published ports such as 25 and 3100).
# CSF sets the FORWARD policy to DROP and netavark's chain only accepts
# established flows and outbound container traffic.
podman network reload --all >/dev/null 2>&1 || true
iptables -C FORWARD -m conntrack --ctstate DNAT -j ACCEPT 2>/dev/null || \
  iptables -I FORWARD 1 -m conntrack --ctstate DNAT -j ACCEPT
