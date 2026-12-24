# Agent instructions

EVPN Gateway Appliance (EGA) connects OpenShift EVPN to AWS through a bootc image, disk
images, an AMI and an Ansible collection. This public repository holds the collection
(`ansible/`, see its README), CI entry points and the delivery plans
(`plans/context/evpn-aws/`). Check the tree before assuming other product source exists.

## Working here

- For plan, CI or collection changes, use the reading map in
  `plans/context/evpn-aws/agent-guide.md` to choose which plans to open. Before fixing
  something `source-audit.md` records, read that row: some fixes depend on an open decision.
- Jira acceptance criteria are the requirements. A decision exists only when
  `plans/context/evpn-aws/kickoff-decisions.md` records an accountable owner, date and
  evidence (owners in its table are proposed). Other plan content is a proposal or dated
  evidence to recheck; merged code is current state.
- Keep plan file names, decision numbers and headings or audit-row titles that source comments
  cite stable; if a rename is needed, `git grep` and update every reference.
- Sign off every commit for the DCO (`git commit -s`).
- Start PR titles with a Jira key (`CORENET-1234: ...`) or `NO-JIRA:` for untracked changes;
  Tide needs one. Ask if unsure. Draft PRs get no CI until marked ready or someone comments
  `/test all`.

## Implementing and reviewing changes

- Trace the supported entry points and input sources before changing behavior.
  Add a fallback only when a supported caller needs it, and test through that caller.
- Identify the supported starting releases before adding upgrade handling. Treat older,
  unreleased `main` snapshots as development state unless a migration is explicitly
  required. Test redeploy and teardown for the current configuration independently.
- When an input or derived value changes from one item to a list, trace every caller,
  including templates, service hooks, and test assertions. Check the existing
  single-item case and verify that the new path handles every item.
- For each review comment, check the current diff and follow the requested change
  where it fits the documented contract. If a different implementation is needed,
  name the caller, requirement or test that explains the difference.
- Push each review fix to the PR branch before replying, and reference the commit
  it lands in. A reply describing unpushed local work leaves the reviewer and CI
  validating different code.
- Exercise the shipped entry point in end-to-end tests. Use focused tests to
  verify the behavior that changed, then run relevant existing scenarios to catch
  regressions.
- Report the commit tested, scenario names, and the image or environment used.
  State what was observed and which acceptance criteria still need validation.

## Verify

```bash
make check OFFLINE=1              # Prow's gate (make verify OFFLINE=1); Prow swaps the image base
make check OFFLINE=1 TERMS=path   # also screens names listed in a private file outside the repo
make check USE_IMAGE=0            # no OFFLINE: online link/pin/Galaxy checks; needs host gh auth
```

Run the first before committing and before pushing. `USE_IMAGE=0` uses host tools, so results
can differ from Prow. In a linked Git worktree the image path fails (its copied `.git` points
outside the build context); run `make check OFFLINE=1 USE_IMAGE=0` there.

## Public repository

- Never commit customer or support material, credentials, account IDs, private lab
  inventories, raw Jira exports or internal chat. Cite internal sources by ticket key or link
  and summarize them.
- Never push the internal prototype's history; import a reviewed snapshot
  (`plans/context/evpn-aws/source-audit.md#0-public-import`).
