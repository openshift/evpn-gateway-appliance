module Rollout {
  pure val peers = Set(1, 2)
  pure def prior(id: int): str = if (id == 1) "prior-A" else "prior-B"

  type Node = { booted: str, nextBoot: str, fallback: str, bgp: bool, fabric: bool }
  type State = {
    phase: str, peer: int, baseline: Set[int], copies: Set[int], staged: Set[int],
    finalChecks: Set[int], bootSelection: str, recoveryChecked: bool, servingChecks: Set[int], preBootChecks: Set[int], rejectedStage: str, healthyAtCheck: Set[int], passed: Set[int], rejected: Set[int], nodes: int -> Node
  }
  var s: State

  pure def initialNode(id: int): Node =
    { booted: prior(id), nextBoot: "none", fallback: "none", bgp: true, fabric: true }

  action init = s' = {
    phase: "preflight", peer: 1, baseline: Set(), copies: Set(), staged: Set(),
    finalChecks: Set(), bootSelection: "none", recoveryChecked: false, servingChecks: Set(), preBootChecks: Set(), rejectedStage: "none", healthyAtCheck: Set(), passed: Set(), rejected: Set(), nodes: peers.mapBy(id => initialNode(id))
  }

  val p = s.peer
  val n = s.nodes.get(p)
  pure def update(st: State, id: int, node: Node): State =
    { ...st, nodes: st.nodes.set(id, node) }
  val terminal = Set("done", "recovered", "stopped", "cancelled").contains(s.phase)

  action preflight = all {
    s.phase == "preflight",
    nondet id = peers.exclude(s.baseline).oneOf()
    s' = { ...s, baseline: s.baseline.union(Set(id)) }
  }

  action distribute = all {
    s.phase == "preflight", s.baseline == peers,
    s' = { ...s, phase: "distribute" }
  }

  action verifyCopy = all {
    s.phase == "distribute",
    nondet id = peers.exclude(s.copies).oneOf()
    s' = { ...s, copies: s.copies.union(Set(id)) }
  }

  val serving = s.nodes.get(3 - p)
  val beforeGate = Set("distribute", "handoff").contains(s.phase) and s.copies == peers

  action checkServing = all {
    beforeGate, serving.bgp and serving.fabric,
    s' = { ...s, phase: "ready", servingChecks: s.servingChecks.union(Set(p)) }
  }

  action loseServingBgp = all {
    beforeGate or Set("ready", "stageCheck", "staged", "bootReady", "rescue", "rollbackReady", "finalCheck").contains(s.phase), serving.bgp,
    s' = update(s, 3 - p, { ...serving, bgp: false })
  }

  action stage = all {
    s.phase == "ready",
    nondet observed = Set("candidate", "unrelated").oneOf()
    s' = update({ ...s, phase: "stageCheck", staged: s.staged.union(Set(p)) }, p,
                { ...n, nextBoot: observed })
  }

  action validateStage = all {
    s.phase == "stageCheck", n.nextBoot == "candidate", n.booted == prior(p),
    s' = { ...s, phase: "staged" }
  }

  action rejectStage = all {
    s.phase == "stageCheck",
    s' = { ...s, phase: "cancel", rejectedStage: n.nextBoot }
  }

  action cancelOwnedStage = all {
    s.phase == "cancel", n.nextBoot == "candidate", n.booted == prior(p),
    s' = update({ ...s, phase: "cancelled" }, p, { ...n, nextBoot: "none" })
  }

  action recheckServing = all {
    s.phase == "staged",
    nondet reachable = Set(true, false).oneOf()
    s' = if (reachable and serving.bgp and serving.fabric)
         { ...s, phase: "bootReady", preBootChecks: s.preBootChecks.union(Set(p)) }
         else { ...s, phase: "cancel", rejectedStage: n.nextBoot }
  }

  action replacePending = all {
    Set("staged", "bootReady").contains(s.phase), n.nextBoot == "candidate",
    s' = update(s, p, { ...n, nextBoot: "unrelated" })
  }

  action bootCandidate = all {
    s.phase == "bootReady", n.booted == prior(p), n.nextBoot == "candidate",
    nondet observed = Set(n.nextBoot, "unexpected").oneOf()
    nondet slot = Set(n.booted, "unexpected").oneOf()
    s' = update({ ...s, phase: "inspect", bootSelection: n.nextBoot }, p,
                { booted: observed, nextBoot: "none", fallback: slot, bgp: false, fabric: false })
  }

  action inspect = all {
    s.phase == "inspect", n.booted == "candidate", n.fallback == prior(p),
    nondet bgpUp = Set(true, false).oneOf()
    nondet fabricUp = Set(true, false).oneOf()
    val evidence = if (bgpUp and fabricUp) s.healthyAtCheck.union(Set(p)) else s.healthyAtCheck
    s' = update({ ...s, phase: "validate", healthyAtCheck: evidence }, p,
                { ...n, bgp: bgpUp, fabric: fabricUp })
  }

  action accept = all {
    s.phase == "validate", n.bgp and n.fabric,
    s' = { ...s, passed: s.passed.union(Set(p)), peer: 2,
           phase: if (p == 1) "handoff" else "finalCheck" }
  }

  action observeFinal = all {
    s.phase == "finalCheck",
    nondet id = peers.exclude(s.finalChecks).oneOf()
    val node = s.nodes.get(id)
    val seen = s.finalChecks.union(Set(id))
    s' = if (node.bgp and node.fabric)
         { ...s, finalChecks: seen, phase: if (seen == peers) "done" else "finalCheck" }
         else { ...s, phase: "stopped" }
  }

  action reject = all {
    s.phase == "validate", not(n.bgp and n.fabric),
    s' = { ...s, phase: "rescue", rejected: s.rejected.union(Set(p)) }
  }

  action loseRollbackSlot = all {
    Set("rescue", "rollbackReady").contains(s.phase), n.fallback == prior(p),
    s' = update(s, p, { ...n, fallback: "unexpected" })
  }

  action checkRecoveryServing = all {
    s.phase == "rescue", serving.bgp and serving.fabric,
    s' = { ...s, phase: "rollbackReady", recoveryChecked: true }
  }

  action queuePrior = all {
    s.phase == "rollbackReady", n.booted == "candidate", n.fallback == prior(p), n.nextBoot == "none",
    s' = update({ ...s, phase: "queued" }, p, { ...n, nextBoot: n.fallback })
  }

  action observeRecovery(observed: str, slot: str, bgpUp: bool, fabricUp: bool): bool = all {
    s.phase == "queued", n.nextBoot == prior(p),
    s' = update({ ...s, phase: "checkRecovery" }, p,
                { booted: observed, nextBoot: "none", fallback: slot, bgp: bgpUp, fabric: fabricUp })
  }

  action bootPrior = {
    nondet observed = Set(n.nextBoot, "unexpected").oneOf()
    nondet slot = Set(n.booted, "unexpected").oneOf()
    nondet bgpUp = Set(true, false).oneOf()
    nondet fabricUp = Set(true, false).oneOf()
    observeRecovery(observed, slot, bgpUp, fabricUp)
  }

  action confirmRecovery = all {
    s.phase == "checkRecovery", n.booted == prior(p), n.fallback == "candidate", n.bgp and n.fabric,
    s' = { ...s, phase: "recovered" }
  }

  action forward = any {
    preflight, distribute, verifyCopy, stage, bootCandidate, inspect, accept, reject,
    checkServing, loseServingBgp, validateStage, rejectStage, cancelOwnedStage, recheckServing, replacePending, observeFinal, checkRecoveryServing
  }
  action halt = all { not(terminal), s' = { ...s, phase: "stopped" } }
  action step = any {
    forward, loseRollbackSlot, queuePrior, bootPrior, confirmRecovery, halt,
    all { terminal, s' = s }
  }

  val recovering = Set("rollbackReady", "queued", "checkRecovery").contains(s.phase)
  action operationalRecoveryStep = any {
    forward, queuePrior, observeRecovery(n.nextBoot, n.booted, true, true), confirmRecovery,
    all { not(recovering), halt },
    all { terminal, s' = s }
  }

  val fleetBarrier = s.staged.size() == 0 or (s.baseline == peers and s.copies == peers)
  val serialHandoff = not(s.staged.contains(2)) or s.passed.contains(1)
  val stopOnFailure = not(s.rejected.contains(1)) or not(s.staged.contains(2))
  val validAcceptance = s.passed.subseteq(s.healthyAtCheck) and
    s.passed.forall(id => s.nodes.get(id).booted == "candidate" and not(s.rejected.contains(id)))
  val safeRollbackTarget = s.phase != "queued" or (n.nextBoot == prior(p) and s.recoveryChecked)
  val validSuccess = s.phase != "done" or (s.finalChecks == peers and s.passed == peers and s.rejected.size() == 0)
  val validRecovery = s.phase != "recovered" or
    (s.rejected.contains(p) and n.booted == prior(p) and n.nextBoot == "none" and
      n.fallback == "candidate" and n.bgp and n.fabric)
  val safeCancellation = s.phase != "cancelled" or
    (s.rejectedStage == "candidate" and n.booted == prior(p) and n.nextBoot == "none")
  val observedServing = s.staged.subseteq(s.servingChecks)
  val checkedBeforeBoot = s.phase != "inspect" or (s.preBootChecks.contains(p) and s.bootSelection == "candidate")
  val safety = checkedBeforeBoot and observedServing and safeCancellation and fleetBarrier and serialHandoff and stopOnFailure and validAcceptance and
    safeRollbackTarget and validSuccess and validRecovery

  val success = s.phase == "done"
  val recoveredA = s.phase == "recovered" and p == 1
  val recoveredB = s.phase == "recovered" and p == 2
  val stillHealthyAtHandoff = not(s.staged.contains(2)) or s.nodes.get(1).bgp
  temporal finishes = weakFair(step, s).implies(eventually(terminal))
  temporal restores = weakFair(operationalRecoveryStep, s).implies(
    leadsTo(s.phase == "rollbackReady", s.phase == "recovered"))
}
