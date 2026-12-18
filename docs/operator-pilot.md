# HomeBot operator pilot

Open Automation Center → Open operator desk. Each preview runs local rules, with no calls to AI or remote services. Use only synthetic inputs during testing. In HomeBot, refreshing Automation Center updates the diagnostics from saved runs. The standalone build only has manual inputs. Switching views can discard unsaved history. Remembering drafts is optional and stores plain text in this profile.

## Reproduce

- From the repository root run `node scripts/operator-check.mjs` and `node scripts/operator-preview.mjs`. Open HomeBot-Operator.html locally.
- Inside widget with dependencies installed run `npx tsc --noEmit` and `npm test -- --testPathPattern=automation`. The automation operator suite stubs model and n8n traffic. No live credentials are needed.
- In an isolated Pro profile with n8n disconnected and a local provider, use the two manual demo templates or ask chat to create them. Check that IDs persist across a restart, last output is meaningful, no webhook is attached, and rerunning by name keeps the same ID. Chat can use your configured providers. Local previews never do.
- Quote rescue selects Q1 and Q3, NZ$420 offered, excluding the won and recent quotes. Intake sends A to human review and holds B and C. These are examples, not real earnings or rights clearance.
- A review export contains the draft and role in plain text. Import on a second device, record a review there, export the result, and import it back. Decisions are advisory. The desktop user must verify the sender. No server, device pairing, automatic approval or publishing.
- Presets contain only an assistant name and built-in workflow ID. Importing one loads the sample rows. Never use imported names unreviewed in chat.

## Scope

New manual demo templates start with n8n off. New chat and UI records keep their deployment preference. Existing linked webhooks and legacy records retain their earlier behavior. An absent or blank model response now records an error. No changes to billing or licensing. The desktop operator desk is a local drafting feature. The paid automation actions still use the main-process gates.

The existing Project Dashboard provides read-only status. PR 515 is a separate, conflicting proposal. Reconcile its changes to AutomationCenter, ipc-handlers and message-router before combining branches. Do not activate project sweeps or write-capable workflows on a review machine.
