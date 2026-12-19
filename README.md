# Date Organiser

**A shared planner for couples who find out when they’re free at different times.**

You both want a weekend away. Saturday works for both of you, but one of you is still waiting for Sunday’s rota. I wanted the planner to suggest something you could do on Saturday and keep the weekend idea alive without committing either of you to Sunday.

I came up with Date Organiser, designed the interface and defined the scheduling algorithms and the rules for AI-assisted planning. I directed development and used AI to generate the code.

## One calendar, two different answers

| Idea | Saturday | Sunday | What the planner can suggest |
| --- | --- | --- | --- |
| Lunch by the coast | Both free | — | Saturday lunch |
| Overnight stay | Both free | One rota pending | Save the idea with the date open |
| Overnight stay, after the rota arrives | Both free | Both free | A weekend away, if nothing else is booked |

*Illustrative scenario. These are alternative choices for the same weekend.*

I gave each person a way to say how far ahead they know their schedule. A blank day inside that period means they’re unavailable. Beyond it, the planner treats a blank day as unknown. That distinction lets a couple see whether they need to find another date or just wait for more information.

## Why a three-day trip counts once and blocks three days

I had to answer two different questions about each booking. Does it occupy a day we need? And how many outings have we already planned close together?

For availability, every day of a trip matters. For pacing, the whole trip counts as one outing. I used a rolling week so a Monday boundary wouldn’t hide a crowded weekend.

Consider a trip on **10–12 December** and dinner on **16 December**. Here’s a boundary case from the scheduling tests.

| Proposed outing | What changes | Pacing check |
| --- | --- | --- |
| 17 December | The trip’s final day, dinner and the outing all fall within 11–17 December. | Look for a later date |
| 19 December | No seven-day span touches all three events. | Passes this check |

The 17th is free on both calendars. It still makes a poor automatic suggestion. I designed the planner to look ahead for a better gap, while keeping the final choice with the couple.

## Where I let the AI make suggestions

I wanted the assistant to help with open-ended questions like where to go and what to do. The calendar rules decide which dates the app can recommend. That also means a request to find another free day can be answered without a model call.

One test gives the assistant a deliberately contradictory response. It marks a proposal as ready while still asking *“Which evening works?”* The app keeps the proposal open until the missing detail is resolved. I wanted the couple to see exactly what was left to decide before they committed.

---

**Project context** · Personal web application built with TypeScript, React, Next.js, Supabase and the OpenAI API. This case study uses illustrative calendar entries and simulated AI responses.
