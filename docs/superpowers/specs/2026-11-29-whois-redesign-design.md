# Whois profiles and unexpected command errors

Date: 2026-11-29
Status: approved by the user on 2026-11-29; proceed with implementation
Inspected baseline: `origin/main` at `f3eebbb61ee1396089fc3dd6259da874e660d2c1`.
Builder check: independent reviewer completed on 2026-11-29; no material unanswered questions or internal contradictions. This is a design review, not implementation or live validation.

## Intent

Redesign all five `/whois` commands (`user`, `server`, `role`, `channel`, `emoji`) as coherent Discord Components V2 profiles. Make unexpected command errors readable and actionable, while retaining useful diagnostics for bot owners. The current server profile needs pagination just to see its images, and the current owner error is essentially a code block. Neither is a good presentation for everyday use.

This is a full presentation redesign, plus the two defects found during the earlier beta investigation: incomplete cached members in `whois user`, and the number of omitted server roles. It does not change command names, options, permission policy, moderation behavior, storage, or deployment configuration.

## Decisions and provenance

- The user requested a complete redesign, mockups, and a Superpowers spec.
- The user selected **approach 2: a shared rendering module**.
- The previous conversation summary records profile style C (banner where available), a server image gallery without interactive controls, and error A for ordinary users / B for owners. Carry these forward as the visual direction for this document, rather than reopening the alternatives.
- Builder proposals carried forward for approval: public successful replies except `channel`; this deliberately makes `emoji` public, where it is currently ephemeral. Expected denials remain ephemeral. `role` retains its moderator requirement.
- Builder proposal: deliver through two PRs, first member recovery and errors, then the five profile layouts and server role count correction. This document does not authorize a deploy or claim beta verification.

## Approaches

1. Compose V2 objects separately in each command. Low initial overhead, but repeats the profile layout and message limits five times.
2. **Selected:** pure render functions in `projects/bot/src/lib/structures/whois/`, with command code loading and translating data. Shared profile composition handles images, headings, sections, footer and message limits; each subject retains its own presentation function.
3. Use component builder classes throughout. Valid technically, but introduces a different construction style from the nearby raw API objects in `roles-menu/render.ts` and `utilities/status.ts`, without solving the data/render boundary on its own.

The shared module is intentionally small. It is not a universal UI framework, a plugin, or a replacement for `renderStatus`.

## Visual contract

One container per successful reply, vertically ordered:

1. Optional hero image in a media gallery.
2. Heading and identity, with a thumbnail accessory when there is one.
3. Short groups of facts, separated only where the topic changes.
4. Optional additional media for server splash images.
5. Quiet footer containing the relevant ID and optional image links.

Use application emojis already defined by the bot, Discord timestamps, native mention rendering with mentions disabled, and localized headings. No invented badges or decorative statistics. No arbitrary CSS, custom fonts, forced circular thumbnails, overlapping avatar/banner, or assumed columns: Discord controls the final layout. A section is used only when it has an accessory; without one, use text displays directly.

Images that do not exist contribute no component or blank space. Do not synthesize a colored banner. Preserve GIFs for animated emoji. Link to original assets in text where useful; no link buttons, collectors, select menus, refresh buttons or pagination in these profiles. Discord's built-in media viewer supplies image enlargement.

The HTML mockups from the conversation are illustrative, with placeholder imagery and sample roles. Their CSS is not an implementation contract. The rules in this document supersede their claims about a colored fallback banner, guaranteed private deferred errors, and guaranteed error reporting.

## Profiles

### User

Public; optional target defaults to the invoking user.

- Global profile banner above the identity when available; avatar beside the heading. Prefer the member avatar in the guild, otherwise the global avatar.
- Display name, account name, mention, bot marker, existing public badges and boost badge.
- Account creation and guild join dates, each with the existing absolute/relative timestamp semantics. Unknown join dates say so; a non-member has no guild section.
- Roles sorted by descending position, excluding `@everyone`; show the total and an honest omitted count if shortened.
- Keep the existing key-permission subset; Administrator is represented as all permissions. No new exhaustive member permission audit.
- ID and a text link to the original avatar; a banner link only when a banner exists.

Data boundary: first resolve the user. Resolve a guild member using the existing `fetchModerationMember` recovery behavior: a cached member with `id === null` triggers a forced REST fetch before avatar, roles or permission getters are used. Reuse that helper for the focused fix, with a comment explaining why a read-only command needs it; avoid redesigning all moderation callers in this work. Only Discord's `UnknownMember` becomes the non-member profile. Missing access, transport failures and other errors remain errors.

The renderer never receives `GuildMember` objects. After successful resolution the command constructs plain profile data; incomplete cached structures cannot reach rendering. A regression must cover an explicit target followed by the default self lookup.

For the new global banner, use a full REST user result rather than assuming interaction/cache data contains it. Reuse this result for global user fields where possible; do not fetch twice just for the same user. If a supplemental banner fetch fails after core identity is available, omit the banner and log the failed optional fetch with IDs and outcome, without user content. A failure to resolve core identity remains fatal. A known absent banner is not an error.

### Server

Public; one static profile replacing `PaginatedMessage`.

- Server banner first, name and icon together; owner and creation date near the identity.
- Member count, text/voice/category counts, AFK channel and timeout, verification level, and role information remain available. Preserve existing channel grouping semantics; do not silently redefine counts while redesigning the display.
- An unavailable member count is labeled unknown, never invented as zero. Existing known zero values remain zero.
- Role list excludes `@everyone` and uses the same count in its heading. At most 15 roles are listed when the full list fits and has at most 15 entries. Above that threshold show the first 14 and the number remaining: 18 roles means 14 shown and 4 more. Any further shortening for text budget recomputes from the actual number shown.
- Where the overview reports a total including `@everyone`, label that explicitly so it cannot be confused with the list count.
- Splash and discovery splash appear in the bottom gallery only when present, with descriptive alternative text. The icon remains accessible through its thumbnail and original-image text link, not a repeated gallery tile.

No controls are needed even when the server has every image. No interactions expire and no interaction-handler state is created.

### Role

Public, with the existing moderator denial path unchanged. Optional target defaults to the invoker's highest role, falling back to `@everyone`.

- Role name, mention and ID; accent in the role's color, existing brand fallback for a colorless role.
- Hex color, hierarchy position, hoisted and mentionable status.
- Separate permissions group with localized names, the existing all-permissions representation for Administrator, and an explicit empty state for zero permissions.
- No banner or fake image. Keep the full permission list whenever the message budget permits. If translation length forces shortening, state the number omitted; never silently lose entries.

### Channel

Always ephemeral. Preserve the check that an explicitly selected channel is viewable by the caller and belongs to the current guild before displaying its name, topic or metadata.

- Name, channel mention and type in the heading; ID in the footer.
- Creation date, parent, position, NSFW status, slowmode, bitrate, user limit, thread archived/locked status, and overwrite count when applicable, using existing type-specific conditions.
- Topic is its own group, capped at 1,024 characters with an ellipsis if shortened. Do not enumerate overwrite targets or add new permission disclosures.
- Absent or inaccessible targets return the existing localized expected error, not an unexpected-error report.

### Emoji

Public on success (builder proposal); invalid or unknown input remains ephemeral.

- Main image in a gallery, then its name or Unicode glyph and kind.
- Custom: ID, animated/static state, creation date, literal mention syntax, original-image link. For a current-guild emoji also retain available author, restricted roles, managed and unavailable state.
- Unicode: preserve the parser and full code-point sequence, including variation selectors and multi-code-point emoji; use the existing Twemoji URL logic.
- External custom emoji retain only facts known from the parsed input; do not infer their author or guild. Preserve the existing rule that a bare unresolved external ID is not enough to build a profile.

## Unexpected error presentation

Scope: the slash-command unexpected-error branch used by `handleCommandError`, including `/whois`. Expected `UserError`, permission denials and recognized Discord/HTTP failures keep their localized status behavior. Context-menu, component and modal error routing is not expanded by this change.

Both versions use an error-colored container and the existing error emoji:

- **A:** a short heading, the command that could not be completed, and a report reference only when a non-empty report ID is available.
- **B:** the same structure, plus a bounded diagnostic block for a bot owner from `OWNERS`. Discord guild ownership alone never enables B.

Proposed source-language strings, replacing the current unexpected-error sentence and raw-owner-only presentation:

| Part                        | Proposed en-US wording                                                                                          |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Heading                     | Something went wrong                                                                                            |
| Body                        | I couldn't complete `{{command}}`.                                                                              |
| Report reference            | Report ID: `{{report}}`                                                                                         |
| Recovery for whois          | Try again in a moment. If this keeps happening, contact the bot developers.                                     |
| Recovery for other commands | Check whether the command took effect before trying again. If this keeps happening, contact the bot developers. |
| Owner detail label          | Technical details · bot owners only                                                                             |

No support button without a configured destination. Do not claim a developer was notified or the event was delivered merely because a capture call returned an ID. The reference is omitted if reporting is disabled, fails, or returns nothing. Preserve existing Sentry initialization and capture/dedup behavior and the error-webhook listener; do not add another SDK or claim exactly-once delivery beyond what the current reporting code guarantees.

Diagnostics contain a bounded error name/code/message (maximum 800 characters after safe formatting), never the full stack, request payload or configuration. Escape code fences and use existing redaction where available; known secret-like URL/token material must not be echoed. Full diagnostics stay in the existing reporting path. Never put these details in a potentially public reply.

### Response timing and visibility

The framework ends an unanswered HTTP response after emitting `commandError`. Keep the initial `interaction.reply()` before the first await. Network reporting or additional fetches cannot precede that reply.

| State at failure                                     | Required delivery                                                                                                                                                                               |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not acknowledged                                     | Send A, or B for an owner, as the initial ephemeral reply.                                                                                                                                      |
| Acknowledged/deferred, visibility not reliably known | First send only A through the existing follow-up path to complete any pending response. If the invoker is an owner, send B in a second explicitly ephemeral follow-up after the first succeeds. |

The framework currently does not distinguish a prior reply from a defer here. Discord can inherit the defer's public visibility for the first follow-up; merely setting `Ephemeral` does not guarantee privacy. Therefore that first payload must always be safe to publish. A second follow-up is the private owner diagnostics message. If sending the first fails, do not risk sending diagnostic content as a replacement first follow-up; log the delivery failure and preserve reporting.

Successful `user` and `server` commands retain public deferral. Set `IsComponentsV2` on the final update, not on the initial defer. If converting an existing content/embed response, clear incompatible fields using the established update contract. Fresh V2 payloads omit `content` and `embeds`.

## Module and data contract

Proposed module layout (exact file split is left to implementation):

- `whois/types.ts`: plain subject-specific profile inputs; use tagged variants for guild member/global user and Unicode/custom emoji rather than unrelated optional fields and flags.
- `whois/profile.ts`: pure composition, escaping and bounded lists; no gateway, container, clock, fetch, translation lookup or logging.
- `whois/render.ts` or subject files: five typed subject renderers returning API component objects plus safe mention configuration. Inputs contain translated labels, resolved emoji strings and formatted timestamps.
- `utilities/status.ts` or a small neighboring error renderer: compose A/B using existing status colors and emojis; keep unexpected-error reporting in the command listener layer.

Commands own authorization, API/cache loading, translation and deferral. Each renderer accepts only resolved values and returns a payload synchronously. Use current `discord-api-types/v10` types; no new dependency. The caller explicitly chooses success visibility so an ephemeral default cannot accidentally change `user`, `server` or `role`.

## Payload limits and localization

Use an application budget of at most 4,000 visible text characters per message, at most 40 total nested components, and 1–10 items in each nonempty gallery. Count the complete output, including translated labels, markdown and footer; verify exact API constraints during implementation against current Discord documentation.

Do not split mentions, timestamps or markdown links in half. Build lists from complete entries and reserve space for their localized omitted-count suffix. Required identity, core facts and footer take priority; shorten role/permission lists and topic prose first. Unexpectedly long dynamic names are escaped and bounded; optional decorative content is omitted before core facts. Never use pagination to compensate for overflow. No empty text displays, galleries or sections.

Every payload uses `allowed_mentions: { parse: [] }`, including edits and error follow-ups. Escape user-controlled names and topic text without escaping deliberately generated mentions/timestamps. V2 is irreversible for a message: all later replacements must remain V2.

Reuse current locale keys for unchanged labels and add en-US keys only for new headings, recovery text, empty states or explicit counts. Other languages use the existing en-US fallback until translated. Regenerate i18next types through the Stars tooling; do not edit generated declarations manually. Command builders are unchanged, so command-option codegen changes are not expected.

## Acceptance and verification

Tests must exercise exported behavior, not private helper names or whole-renderer snapshots:

1. Member with complete cached data, member with `id === null` recovered from REST, UnknownMember as a global profile, and access/network errors propagated. Explicit-target then default-self regression.
2. Every profile with minimal data and full data; user/server with and without images, animated custom emoji and compound Unicode emoji, zero roles and many roles.
3. Server role counts at 0, 15, 16 and 18; further budget shortening still reports the correct remainder.
4. Channel visibility denial and cross-guild rejection; role moderator denial; success/denial visibility for all five commands.
5. Owner versus non-owner error, reporting off/failed/available, unsafe or oversized error text, response before the first await, and deferred public errors never exposing diagnostics in their first payload.
6. Long translated strings and long lists stay within the payload budget, retain whole tokens, contain no incompatible content/embed fields and never enable mentions.

Implementation validation: run the repository-required `check` workflow before commit/push/PR. The inspected root package has no literal `check` script; resolve the project's check procedure and record that gap rather than claiming `pnpm check` passed. At minimum run lint/format, typecheck, relevant tests then the full suite, knip, build and locale/codegen checks appropriate to the changed files. Historical Windows `worker.test.ts` path failures are not automatic waivers: re-check and distinguish unrelated baseline failures from new ones.

Live acceptance after an explicitly authorized beta rollout: run each command in **Wolfstar laboratory v2**, targeting **WolfStar Beta**, through the Discord MCP requested by the user. Check desktop and narrow/mobile presentation if available, user with/without banner, member/non-member, role with Administrator/none/many permissions, inaccessible channel, and Unicode/static/animated emoji. Exercise the error renderer in a controlled test path; do not deliberately break the live bot. If MCP or a fixture is unavailable, mark that scenario unverified, never passed.

## Delivery and remaining decisions

The spec is the deliverable for the current stage. Product implementation waits for approval of this document under the requested Superpowers brainstorming workflow. The proposed two-PR split is an implementation sequencing choice, not a reason to require another architecture discussion.

The current primary checkout contains unrelated uncommitted files and is behind the inspected baseline. Do not reset or stage those files. Start implementation from current upstream in a task-owned `wt` worktree, re-check whether the described paths have changed, and use Wolfstar's PR workflow. Keep this spec with the implementation once approved. No deploy, merge, or live smoke result is implied by writing it.

The builder may settle exact file split, helper names, component grouping, text-budget allocation and test-fixture mechanics within these contracts. Material changes to visibility, permission policy, information shown or diagnostic exposure require updating the design.

## References

- Baseline files: `commands/Tools/whois/*.ts`, `listeners/commands/_chat-input-shared.ts`, `listeners/commands/_shared.ts`, `lib/moderation/common/members.ts`, `lib/structures/roles-menu/render.ts`, `lib/utilities/status.ts` under `projects/bot/src/`.
- [Discord component reference](https://docs.discord.com/developers/components/reference), consulted through Context7 on 2026-11-29.
- [Discord interaction responses](https://docs.discord.com/developers/interactions/receiving-and-responding), consulted through Context7 on 2026-11-29.
- Historical visual explorations: `2026-11-29-whois-mockups/whois-user-style.html`, `2026-11-29-whois-mockups/whois-server.html`, `2026-11-29-whois-mockups/error-message.html`. These are original explorations, not updated final screenshots; this spec governs discrepancies.
