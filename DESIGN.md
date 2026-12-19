# WolfStar Discord design

Use this contract when creating or changing Discord messages, embeds, components and modals.
It defines the default design and the reasons for each supported variant.
Read it before implementing a visible change.

WolfStar should feel like one bot: clear titles, compact rows, predictable controls and explicit outcomes.
Discord owns fonts, spacing, button sizes and light or dark themes.
Define the message structure and meaning instead of inventing CSS values that Discord cannot render.

These rules govern new work and changes to existing surfaces.
Source links show reusable patterns; they do not imply that every existing command follows every rule.

## Choose the surface

| User task                                                | Default surface                                           | Reference                                                                                                                              |
| -------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Read a short answer without structure                    | Plain text                                                | Keep the answer direct; avoid a decorative card                                                                                        |
| Understand success, failure, a warning or an explanation | One Components V2 status container                        | [`renderStatus`](projects/bot/src/lib/utilities/status.ts)                                                                             |
| Browse, configure, filter or act on entries              | Components V2 panel                                       | [`/settings server`](projects/bot/src/lib/structures/settings-menu/render.ts)                                                          |
| Inspect one member, role, channel or server              | Components V2 profile                                     | [`renderWhoisProfile`](projects/bot/src/lib/structures/whois/profile.ts)                                                               |
| Record a server event in a log channel                   | Event embed, with the server's optional components layout | [`sendSimpleLog`](projects/bot/src/lib/moderation/logs/simple.ts), [`toComponentsLog`](projects/bot/src/lib/moderation/logs/layout.ts) |
| Enter text, upload a file or edit several related values | Native modal                                              | [Case editor](projects/bot/src/lib/structures/case-menu/view.ts)                                                                       |

Use Components V2 for new panels. Retain the event log format selected by the server.
Do not redesign an event record as an interactive settings menu.

Components V2 messages use `MessageFlags.IsComponentsV2`.
They cannot combine populated `content` or `embeds` with the component body.
Use Text Display, Container and media components instead.
The flag cannot be removed from an existing message.
See [Discord's components overview](https://docs.discord.com/developers/components/overview).

## Panel anatomy

Use `/settings server` as the reference for a panel with sections.
Keep the header, selected section and navigation in the same order after every update.

```text
Header Container
  Section
    Text Display: title and server or user context
    Accessory: refresh button
  Action Row: section or module select

Body Container
  Optional description or actionable notice
  Section: entry title and value or description
    Accessory: one button for that entry
  More entries
  Optional separated group of destructive actions
  Optional context, expiry or draft note

Action Row: back, previous, page indicator, next
```

The diagram describes content order, not a requirement to include every optional control.
Small editors can use one container. Lists without sections can omit the section selector.
Place workflow actions after the body entries, inside the body or directly below it.
Keep that placement consistent within the feature.

- The header answers what is open and whose data it shows.
- The selector changes the section; it never commits a draft.
- Each entry has one clear purpose. Put its action beside its text.
- Keep navigation after the content. Disable unavailable page directions.
- Separate reset or delete controls from ordinary edits. State their scope beside them.

Use a Section accessory for one edit, open or toggle button.
Use an overflow menu as a Section accessory for the actions on a log, at the bottom of its container. The Section text says what the menu is for.
Use an Action Row for related commands or a native select.
Avoid a detached row of edit buttons whose targets are distant from their labels.

### Text hierarchy and density

Use `##` for a panel title and `###` for a subsection or compact profile title.
Use bold for entry labels and normal text for values or explanations.
Reserve `-#` for secondary details, such as timestamps, expiry and short descriptions.
Keep errors, consequences and required actions in normal text.

Use separators between different groups, not between every sentence.
Avoid repeated titles, empty fields and invisible characters used to imitate a grid.
Read the layout as one vertical column. Discord can wrap buttons and inline fields on narrow screens.

Start new lists with five entries per page. Reduce that count when entries need several lines.
Preserve established limits when changing an existing menu, unless its content requires a different budget:

| Reference                                                           | Entries per page |
| ------------------------------------------------------------------- | ---------------- |
| [Cases](projects/bot/src/lib/structures/case-menu/list.ts)          | 5                |
| [Commands](projects/bot/src/lib/structures/commands-menu/render.ts) | 5                |
| [Settings](projects/bot/src/lib/structures/settings-menu/render.ts) | 7                |
| [Roles](projects/bot/src/lib/structures/roles-menu/render.ts)       | 8                |

Paginate lists instead of shrinking descriptions or filling the entire component budget.
When shortening user content, preserve complete mentions, links and timestamps. Show that entries were omitted.
The [profile renderer](projects/bot/src/lib/structures/whois/profile.ts) demonstrates bounded text and omitted-entry counts.

### Summaries of a module

A `show` command answers with the summary of a module: how it is set up, what it does now and what keeps it from acting.
Follow [`/antinuke show`](projects/bot/src/lib/moderation/antinuke/commands.ts) and use the same shape for every module.
It is one ephemeral Components V2 message with one container and no accent color.

```text
## {module emoji} Title
{checkbox} **Status**: On or Off
{icon} **Setting**: value
(one line per setting, each with its own icon)
---
### {icon} Group of related facts
{icon} **Name**: value
---
### {icon} Current state or latest events
One line per entry, or one line that says there is none
---
### {Warning} What keeps it from acting
One line per problem (only when there is one)
```

- The title is `##` with the module emoji. Groups are `###` with an icon. Do not use a bold line as a group title.
- Open with the status line: `Checked` when on, `Unchecked` when off.
- Start every setting and group line with an icon, and write its label in bold followed by the value: `**Label**: value`. The lines of the current state group (an incident, the raid mode, the sentence that says there is none) have no icon.
- Separate groups with a divider. Keep settings in the first block and do not repeat the title.
- Show an empty value as `None`, not as a blank. Show an empty list as one sentence, such as `No incident yet.`
- List problems as plain lines, without a dash. Show the group only when there is a problem.
- Reuse the icons of the registry before adding one: `LogChannel`, `AlertRole`, `Hourglass`, `Timer`, `Lock`, `History`.
- Mention with `allowed_mentions: { parse: [] }` and keep the message ephemeral.

## Embeds and event records

Event embeds record what happened. They use this anatomy:

```text
Author: subject name and identifying context
Description: event details and changes
Fields: related facts, only when they help scanning
Thumbnail or image: evidence or the subject's relevant media
Footer: event name
Timestamp: event time
```

Keep the event name in the footer for the existing log pipeline.
The components adapter uses that footer as its title and moves the author below it.
See the [embed adapter](projects/bot/src/lib/moderation/logs/layout.ts).
Its fallback preserves messages with multiple embeds, files or existing components.
Do not force those messages through a new layout without preserving their content.

Put the actor beside the action when the actor is known.
Show before and after values together for an update. Omit facts that the event cannot establish.
Keep stable IDs available where moderators need to distinguish people or objects with the same name.
Use inline fields only for short facts that remain understandable when stacked.
Use full-width fields for reasons, changes and quoted content.

Use an avatar or icon as a thumbnail when it identifies the subject.
Use a larger image or Media Gallery for evidence, an avatar preview or other requested media.
Include descriptive media text where the component supports it.
Do not add mascots, banners, repeated bot logos or large decorative images to operational messages.

For new interactive details, follow the [case view](projects/bot/src/lib/structures/case-menu/view.ts).
Keep private staff notes and evidence out of public variants.

## Colors and emphasis

Color communicates a surface or outcome. Pair it with text and the relevant icon.
Use semantic constants from [`constants.ts`](projects/bot/src/lib/utilities/constants.ts) where they exist.
The menu accent is a shared design value, even where renderers define it locally.

| Meaning                            | Accent                      | Use                                           |
| ---------------------------------- | --------------------------- | --------------------------------------------- |
| Configuration and management panel | `0x5865f2`                  | Settings and Auto Moderation menus            |
| Neutral information or detail      | No accent                   | Informational status and neutral case details |
| Successful outcome                 | `Colors.Green`, `0x4caf50`  | Standard success status                       |
| Warning or partial outcome         | `Colors.Yellow`, `0xffeb3b` | Something needs attention                     |
| Failed outcome                     | `Colors.Red`, `0xf44336`    | The requested action failed                   |

The [status renderer](projects/bot/src/lib/utilities/status.ts) owns the outcome palette.
Successful moderation replies use the action emoji without a green accent.
Preserve that variant through [`renderModerationOutput`](projects/bot/src/lib/moderation/structures/ModerationCommand.ts).

Event logs retain their event colors. A removed object does not mean that the bot failed.
Reports use an attention accent, `0xed4245`, and a closed accent, `0x4f545c`.
Keep their state label visible; see the [report renderer](projects/bot/src/lib/moderation/reports/render.ts).
Do not reuse those variants as a second generic error palette.

`BrandingColors.Primary` and `BrandingColors.Secondary` identify the brand.
They do not replace the status palette or justify red accents on every panel.

## Controls and editing

| Button style | Meaning                                                     |
| ------------ | ----------------------------------------------------------- |
| `Secondary`  | Navigate, refresh, open, edit, cancel or toggle             |
| `Primary`    | The main next action, such as reviewing choices             |
| `Success`    | Confirm a positive final action, such as saving a setup     |
| `Danger`     | Delete, reset or confirm another destructive action         |
| `Link`       | Open an external destination; use a clear destination label |

Use one emphasized next action per group.
Use secondary buttons when actions have equal importance.
Label consequential actions with their outcome. Avoid an unexplained confirmation button.
An initial delete control may remain secondary when it only opens a confirmation.
Use a danger button for the final destructive confirmation.

Checkbox buttons represent the current state, using `Checked` or `Unchecked` application emojis.
Keep both states secondary. A setting that is enabled is not a successful command result.
Place the setting label and its meaning beside the checkbox.
Recognizable navigation icons may stand alone; unfamiliar or consequential actions need text.

Use Channel Select and Role Select for Discord objects.
Use String Select for a bounded set of translated choices.
Show the current choice when reopening an editor.
If clearing a choice means default, unchanged or disabled, explain that exact behavior beside the control.
Do not require IDs, comma-separated role names or command syntax for a native picker.

Use Label components for modal inputs. Keep each label beside its field and put help in its description.
Prefill editable values and distinguish required fields from optional ones.
Keep related fields together; split longer forms into explicit stages.
See [Discord's modal guide](https://docs.discord.com/developers/components/using-modal-components).

### Immediate edits and drafts

Choose the save behavior before designing the controls.

| Workflow                 | Save behavior                                        | Required feedback                                           |
| ------------------------ | ---------------------------------------------------- | ----------------------------------------------------------- |
| Ordinary settings editor | Write the accepted change and show the stored value  | Report a refusal without showing an unsaved value as stored |
| Setup or import preview  | Keep choices in a draft until the final confirmation | Show a draft notice, a review and the final save action     |
| Destructive action       | Explain scope, request confirmation, then apply      | Cancellation leaves the data intact                         |

In a draft, section changes and refresh preserve every choice.
Review groups the choices by section and offers a way to edit each group.
The final save control appears in Review.
If saving fails, retain valid choices and return to the section that needs correction.
Make the draft lifetime and the effect of cancellation explicit for that workflow.

Do not imply that a normal settings menu has a final save step.
Do not imply that leaving a draft saves it.

## Outcomes, visibility and lifetime

Use [`renderStatus`](projects/bot/src/lib/utilities/status.ts) for consistent outcomes.
Use `renderStatusUpdate` when replacing a prompt or an earlier embed response with a status message.
It clears the old `content` and embeds when applying the components layout.

| State                | Visible behavior                                                                    |
| -------------------- | ----------------------------------------------------------------------------------- |
| Loading              | Acknowledge the interaction, then replace the loading response with its result      |
| Empty                | Explain what is absent and offer a relevant action when the user can create it      |
| Invalid choice       | Explain the problem beside the affected control; retain other valid choices         |
| Failed operation     | State what failed and provide a supported recovery action                           |
| Success              | State the completed change; remove controls that could repeat a completed operation |
| Expired or forbidden | Explain how to reopen the panel or obtain access; do not apply the click            |

Respond or defer within Discord's three-second deadline.
Defer ordinary work before database calls, locks or external requests.
If a click opens a modal, respond with the modal instead of deferring first.
See [Discord's interaction responses](https://docs.discord.com/developers/interactions/receiving-and-responding).

Make configuration panels and private moderation details ephemeral.
Public announcements, logs and explicitly public command variants remain public.
Honor feature settings that control visibility, including `ephemeral-responses`.
Choose visibility before the initial response; editing the message cannot change it.

Check ownership and permissions on every click, including modal submissions.
Use feature-specific custom ID encoders, with unique interactive IDs within each message.
Preserve the selected section and page where the operation permits it.
Clamp pages when a list changes.

Define a menu lifetime and show how to open it again after expiry.
Settings menus use a renewable fifteen-minute lifetime in their [custom IDs](projects/bot/src/lib/structures/settings-menu/ids.ts).
Do not confuse a feature's lifetime with Discord's interaction-token lifetime.
Durable drafts must work across processes and restarts; follow the repository's Redis and lock conventions.

## Icons, words and user content

Use the application emoji registry in [`emojis.ts`](projects/bot/src/lib/utilities/emojis.ts).
Use `Emojis.Name` in text and `getEmojiComponent('Name')` in a component's `emoji` field.
Never paste an environment-specific emoji ID into a renderer.
Add new assets to the registry and upload the same named asset to each application environment.

Reuse the established vocabulary: `Refresh`, `Back`, `ArrowLeft`, `ArrowRight`, `Edit`, `Checked`, `Unchecked`, `Warning` and `Info`.
Use module and category icons for selectors, and action icons for moderation actions.
Do not introduce a separate Unicode icon set for one menu.
The registry owns fallbacks.

Keep visible strings in the locale files. Treat this document's labels as structural examples, not hardcoded product copy.
Use the same translated term for the same action.
Write one idea per sentence. Lead with the outcome or the required action.
Keep technical IDs and diagnostic codes out of ordinary help and error text unless they help recovery.

Use the guild's timestamp formatting and Discord relative timestamps where appropriate.
Escape user-controlled names and quote user-controlled reasons or messages before placing them in formatted content.
See [profile escaping](projects/bot/src/lib/structures/whois/profile.ts) and [log escaping](projects/bot/src/lib/moderation/logs/layout.ts).
Use `allowed_mentions: { parse: [] }` unless the feature explicitly needs a notification.
If a notification is required, allow only its intended recipients.

## Platform budgets and review

These are platform ceilings, not layout targets.
Check the full translated payload, including nested components and accessory buttons.

| Payload                   | Limit                                                          |
| ------------------------- | -------------------------------------------------------------- |
| Components V2 message     | 40 total components; 4,000 characters across all Text Displays |
| Action Row                | 5 buttons or 1 select                                          |
| Button                    | 80 label characters; 1 to 100 `custom_id` characters           |
| String Select             | 25 options                                                     |
| Modal                     | 1 to 5 top-level components; 45 title characters               |
| Embed                     | 256 title characters; 4,096 description characters; 25 fields  |
| Embed field               | 256 name characters; 1,024 value characters                    |
| All embeds in one message | 6,000 combined text characters                                 |

Sources: [component reference](https://docs.discord.com/developers/components/reference),
[modal response limits](https://docs.discord.com/developers/interactions/receiving-and-responding#modal),
and [embed limits](https://docs.discord.com/developers/resources/message#embed-limits).
Expose uploaded media through a supported component when using Components V2.

Before submitting a visible change:

1. Match the surface, anatomy, color and save behavior to this document.
2. Verify defaults, maximum data, long translations and empty states through exported renderers and handlers.
3. Verify ownership, permission denials, expired controls and failed writes for the paths changed.
4. Inspect the result on desktop and a narrow Discord client. Check labels, wrapping, media and light or dark themes.
5. If a new pattern is necessary, describe its user task and update this contract with the implementation.

Reuse an existing feature renderer before adding another rendering layer.
Keep new renderers focused on data and translated text; keep fetching and writes in the interaction handler.
