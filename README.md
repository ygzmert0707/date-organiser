# Date Organiser

**A shared planner for couples who find out when they’re free at different times.**

[**Open the live app · Native Preview**](https://date-organiser-native-preview.ygzmert07.chatgpt.site) · Sign in to access your shared planner.

“Would you like to go away this weekend?” and “Can you do Sunday?” sound like the same question. You might know the answer to the first one immediately and have to wait until Friday for your rota to answer the second.

I wanted **“I’d love to”** to be a useful answer on its own.

**My role** · I came up with Date Organiser, designed the interface and defined the scheduling algorithms and the rules for AI-assisted planning. I directed development and used AI to generate the code.

## What does a skip mean?

Imagine you’ve saved a coastal walk together. It’s pouring outside and the walk comes up in Date Cards. You tap skip. Should it disappear from the list you both put together?

I designed the interaction around the cost of getting that guess wrong. Skipping a new suggestion moves straight to the next card. Skipping a saved idea asks whether to keep it or delete it. That extra tap only appears when someone could lose something they cared enough to save.

I applied the same thinking to a yes. You can **Save it to ideas**, **Make it a date**, or commit to the plan and **Leave date open**.

## When a blank Sunday changes the recommendation

Each person tells the planner how far ahead they know their schedule. Within that period, a blank day means unavailable. Beyond it, a blank day means unknown.

If both people are free on Saturday and one is waiting for Sunday’s rota, the planner can suggest Saturday lunch by the coast. An overnight stay can wait for the rota. Nobody has to chase their partner for an answer they can’t give yet.

## Why a three-day trip counts once and blocks three days

For availability, every day of a trip matters. For pacing, the whole trip counts as one outing. I used a rolling week so a Monday boundary wouldn’t hide a crowded weekend.

Consider a trip on **10–12 December** and dinner on **16 December**. Here’s a boundary case from the scheduling tests.

| Proposed outing | What changes | Pacing check |
| --- | --- | --- |
| 17 December | The trip’s final day, dinner and the outing all fall within 11–17 December. | Look for a later date |
| 19 December | No seven-day span touches all three events. | Passes this check |

The 17th is free on both calendars. It still makes a poor automatic suggestion. I designed the planner to look ahead for a better gap, while keeping the final choice with the couple.

## What happens when the AI says a plan is ready too soon?

I wanted the assistant to help with open-ended questions like where to go and what to do. The calendar rules decide which dates the app can recommend. That also means a request to find another free day can be answered without a model call.

One test gives the assistant a deliberately contradictory response. It marks a proposal as ready while still asking *“Which evening works?”* The app keeps the proposal open until the missing detail is resolved. I wanted the couple to see exactly what was left to decide before they committed.

---

**Project context** · Personal web application built with TypeScript, React, Next.js, Supabase and the OpenAI API. This case study uses illustrative calendar entries and simulated AI responses.
