# Rotate a gateway management SSH key

[Run the rotation playbook](../playbooks/rotate-ssh-key.yml) to replace one management key at a time. It stages the replacement, checks that it can log in to the same booted gateway, then removes the retiring key.

## Use when

An existing Linux account accepts a bare public key from its own `~/.ssh/authorized_keys`. Use a directly reachable management address and port in the inventory. The controller needs OpenSSH with `ssh-add -T`, a running agent, and a verified gateway host key in its default known-hosts files.

## Don't use when

This playbook does not rotate server host keys, bootstrap an account, replace EC2 launch key pairs, or revoke credentials from an SSH CA, a directory service, or another authorized-keys file. It refuses entries with key options such as `from=` or `command=`. The independent login does not use personal SSH configuration, jump hosts or persistent connections.

## How

1. Generate a distinct management key through your credential manager. Use an algorithm permitted by the gateway's crypto policy. Keep private keys on the controller or in its agent. Provide the two bare, single-line public keys as absolute paths ending in `.pub`. Keep those files immutable throughout the job.
2. Load the replacement identity into the controller's agent. Keep the current management credential available to Ansible. Set `ansible_user` to the account being rotated and use the SSH connection plugin without privilege escalation. The sample inventory's local connection must be replaced with a remote management endpoint for the on-prem gateway.
3. Run the playbook against one gateway first. Keep a separate recovery route. A failed login leaves the retiring key in place and rolls back a replacement added by this run. A controller interruption can leave both keys authorized; rerun with the same pair.
4. Run against the remaining gateways. The playbook stops the batch on the first failure. Switch inventory or automation credentials to the replacement after each successful batch. A repeat with the same public keys makes no change on completed hosts.
5. To schedule rotation, have the trusted automation job obtain a distinct old/new credential version pair for each interval. Mount only the public-key files into the job and make the replacement available to its agent. Retain recovery credentials until all hosts succeed. Reusing one pair checks the last rotation; it does not generate another key.

## Example

In a private variables file on the controller:

```yaml
evpn_ssh_retiring_public_key_file: /run/credentials/gateway-v1.pub
evpn_ssh_replacement_public_key_file: /run/credentials/gateway-v2.pub
```

From the collection source directory:

```console
ansible-playbook -i /etc/ansible/gateways.yml playbooks/rotate-ssh-key.yml --limit gateway-a -e @/run/credentials/rotation.yml
```

## Edge cases

For recurring rotation, use the [controller timer and version handoff](scheduled-ssh-rotation.md).
For a one-off run against only the cloud routers in the generated inventory, use
`--limit 'cloud_infra:cloud_workload'`; its default on-prem entry is local.

- Repeat a completed rotation using a credential the gateway still accepts. A failed rollback or an unreachable host needs inspection before continuing.
- Do not run simultaneous rotations or other writers against the same account. A second writer can change authorization between staging and revocation.
- Removing a key does not terminate existing SSH sessions. To qualify revocation, try a fresh, non-multiplexed connection with only the retired identity and confirm the server rejects it; also confirm the replacement can still log in.
- For FIPS qualification, perform both login checks on the booted FIPS candidate. Successful rotation on a development image does not establish FIPS support.
