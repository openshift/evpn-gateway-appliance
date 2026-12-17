# Schedule a gateway management key rotation

Rotate one gateway per controller job and switch the controller's active public-key pointer only after the gateway accepts the replacement and removes the previous entry.

## Use when

Use a dedicated Linux controller account with the installed collection, direct SSH access, verified host keys, and a credential manager that supplies versioned identities through an SSH agent. Use one writer per gateway.

## Don't use when

Do not use this job to generate private keys, enroll a gateway, or manage SSH host keys. A controller with no credential manager or recovery console is not ready for unattended rotation.

## How

1. As administrator, install the collection, which includes the [public-key broker](../playbooks/files/ega-ssh-credential.py). Install the [service](ega-ssh-rotation@.service) and [timer](ega-ssh-rotation@.timer) under `/etc/systemd/system`. Provision the service account `ega-rotation` with its own known-hosts file and inventory at `/etc/ega-rotation/inventory.yml`.
2. Create `/var/lib/ega-rotation/<inventory-host>/` accessible only to that account. Place its current and next **public** keys there as immutable numbered regular files, starting with `1.pub` and `2.pub`. Initialize the relative symlink `current.pub -> 1.pub`. Keep parent directories trusted. Never place private keys there.
3. Have the credential manager load both matching identities into the job's agent at `/run/ega-rotation/agent.sock`. Configure ordinary controller jobs to select `current.pub` with `IdentitiesOnly=yes` using the same agent. The manager must retain both identities until promotion and supply the following version before the next interval.
4. From a recovery console, verify the existing management path, then run the service once. It offers the two reserved identities for initial access, proves the replacement alone on a fresh connection, revokes the old entry, requires a fresh login with the retired key to be denied, and atomically promotes the pointer. Verify ordinary automation connects, the old identity cannot open a new session, and unrelated logins still work.
5. Enable the timer after the first successful handoff. Monitor service failures. Qualify two successive versions on the same booted candidate before production use.

## Example

For an inventory host named `gateway-a`:

```console
gateway=gateway-a
systemctl daemon-reload
systemctl start "ega-ssh-rotation@${gateway}.service"
systemctl enable --now "ega-ssh-rotation@${gateway}.timer"
```

## Edge cases

A missing successor stops the job before contacting the gateway. A failed replacement probe preserves the old authorization. An interruption after revocation but before promotion leaves the same version pair available; rerunning can connect with the replacement. Do not advance the pointer by hand to clear a failed job. A second writer can invalidate the assumptions of an in-progress rotation.

Sites with an existing central version pointer can set `evpn_ssh_credential_program` to the absolute path of their broker. `prepare HOST` must return JSON fields `version`, `created` (boolean), `retiring_public_key_file`, and `replacement_public_key_file`. Return the same outstanding pair on retry. `promote HOST VERSION` must switch only the expected version and tolerate an already completed promotion. Neither operation should print private key material.
