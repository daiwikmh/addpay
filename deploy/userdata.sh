#!/bin/bash
dnf install -y docker rsync
mkdir -p /usr/libexec/docker/cli-plugins
curl -sL https://github.com/docker/compose/releases/latest/download/docker-compose-linux-x86_64 -o /usr/libexec/docker/cli-plugins/docker-compose
chmod +x /usr/libexec/docker/cli-plugins/docker-compose
systemctl enable --now docker
usermod -aG docker ec2-user
mkdir -p /opt/sealwork && chown ec2-user /opt/sealwork
