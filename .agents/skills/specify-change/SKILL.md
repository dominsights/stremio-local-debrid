---
name: specify-change
description: Interview the user and draft or revise a Stremio Local Debrid feature or milestone spec under features/ for a later implement-change run. Use when the user wants to define the scope, acceptance criteria, and verification for an upcoming change.
---

# Specify a change

Produce a repository-ready spec that `$implement-change` can take as input. Work on the spec and feature index only. Implementation, committing, publishing, and deployment are separate requests.

## Establish the scope

1. Start with the user's goal, constraints, and any examples they supplied. Read `AGENTS.md`, `features/README.md`, and `features/_template.md` from the repository root. Read the existing spec if the request extends a tracked feature. For an existing security milestone, keep its M0–M5 filename and reference the relevant stable task IDs in `features/security-hardening/SECURITY_TASKS.md` when available. Check only the relevant design and earlier evidence.
2. Inspect the relevant code, tests, and history read-only to confirm current behavior and identify the contracts the change must preserve. Record the branch and revision if they qualify an observation. Distinguish what the repository demonstrates from what the user reports or wants to change.

## Interview before drafting

1. Briefly reflect what you heard. Ask **one focused question at a time**, starting with the uncertainty that most affects the spec. Wait for the user's answer before asking the next question. Use each answer to choose the next question. Skip questions already answered and establish repository facts through inspection.
2. Cover the desired outcome, who benefits, the problem it solves, what counts as success, relevant compatibility constraints, and what to leave out. Ask for a concrete example when an answer is too broad to test. When a possible answer or tradeoff helps, present it as a proposal for the user to accept or correct. Never turn an unconfirmed guess into a requirement, exclusion, design constraint, or acceptance criterion.
3. Before writing to `features/`, recap the outcome, scope, exclusions, constraints, and acceptance in the user's terms and ask them to confirm or correct it. Incorporate corrections and get explicit confirmation of the revised recap. If a material choice is unresolved or the user is unavailable, say which answer is needed and wait. Silence is not confirmation. Once confirmed, write the spec from the agreed intent.

Interview pattern adapted from [interview-me](https://github.com/addyosmani/agent-skills/blob/main/skills/interview-me/SKILL.md).

## Write the spec

- For a new feature, use `features/<kebab-case-name>/spec.md` and add a planned entry in `features/README.md`. For a follow-up, update the existing spec and keep its previous acceptance and dated evidence recognizable. Update the index when its summary changes. Use repo-relative links and link existing evidence rather than copying it.
- Use the repository template. Describe the observable goal, why the change is needed, included and excluded behavior, existing contracts to preserve, and any dependency on other work. Keep implementation tasks small and traceable to the criteria. Record a design constraint only when it matters to compatibility, safety, or a user decision.
- Write unchecked, numbered acceptance criteria for new work. Cover the main behavior and any relevant failure or compatibility cases. Map each criterion to a focused check or observation, including a pre-fix regression when feasible. Name an existing test, synthetic fixture, or proposed check and the result it must demonstrate. Include `npm run check` as the implementation gate. Label planned verification as **Not run** and give any existing baseline evidence its actual scope.
- When acceptance needs a real browser, Stremio/TV, or a VM, specify the manual steps, expected outcome, evidence to return, and cleanup or rollback if needed. Keep HTTP test evidence distinct from browser or device evidence. Keep credentials, private URLs, real media, and deployment details out of the spec.

## Hand off

Review the spec and any index diff for consistent paths, observable criteria, honest verification status, and unresolved decisions. Share the spec link and the exact next prompt, such as `$implement-change features/<feature>/spec.md`. If a decision is still required, identify it before calling the spec ready for implementation.
