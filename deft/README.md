# Deft

Computer use for agents, part of Manners by Terraform Works.

This development snapshot contains three components.

- [Engine](engine/) handles observations, planning, guarded actions, verification
  and recovery. It includes Cutroom, native Mac experiments and Linux workflows.
- [Worker](worker/) is the earlier TypeScript controller and Swift macOS helper.
  It has its own package manifest and build process.
- [Scoreboard](scoreboard/) contains two frozen evaluation suites for browser
  and office tasks. Their manifests pin the original drivers and graders.

The engine and worker are separate prototypes. Neither has been released as Deft.
