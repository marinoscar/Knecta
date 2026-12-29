# Model selection: approved mocks

These pictures show how an administrator registers models and how people choose one. They belong to [epic #1373](https://github.com/marinoscar/knecta/issues/1373) and were approved by the owner on 2026-12-29. All are in the dark theme. The people and the data are invented. The pictures were made inside the real Knecta web app with a prototype, so menus and controls are the app's own. Build the flow, layout and content shown here. The component kit and the theme decide the components. Nothing shown here is built yet.

## 01-providers-and-models

LLM providers lists each provider with its models, the default and who can use each one. The last provider is a server inside the company network.

![01-providers-and-models, dark](01-providers-and-models.png)

## 02-add-model

An administrator adds a model under a provider and tests the connection, structured output and tool calling.

![02-add-model, dark](02-add-model.png)

## 03-step-settings

Step settings are optional and closed at first. They let a step of an answer use another model of the same provider.

![03-step-settings, dark](03-step-settings.png)

## 04-add-provider

A provider of type OpenAI-compatible points to a server you run. It takes an address and an optional API key.

![04-add-provider, dark](04-add-provider.png)

## 05-model-access

The administrator chooses who may use a model: everyone, or named people and groups. Administrators can always use every model.

![05-model-access, dark](05-model-access.png)

## 06-no-picker

A person with only one model has nothing to choose: the menu has no Model row and the question box shows no model name.

![06-no-picker, dark](06-no-picker.png)

## 07-plus-menu-open

The plus button in the question box holds How to answer and Model. The chosen model is named next to Ask.

![07-plus-menu-open, dark](07-plus-menu-open.png)

## 08-model-list-open

The list shows only the models this person may use, grouped by provider, with the default marked.

![08-model-list-open, dark](08-model-list-open.png)

## 09-deep-research-on

With Deep research chosen, a tag in the question box says so and can be removed.

![09-deep-research-on, dark](09-deep-research-on.png)

## 10-answer-model

Every answer shows the model that wrote it.

![10-answer-model, dark](10-answer-model.png)

## 11-model-removed

When a person loses the chosen model, a notice says that new questions use the default. Old answers keep their model.

![11-model-removed, dark](11-model-removed.png)

## 12-my-default-model

In Settings, a person picks their own default model. They can still choose another one for a question.

![12-my-default-model, dark](12-my-default-model.png)

## 13-plus-menu-phone

On a phone, the plus menu is a bottom sheet.

<img src="13-plus-menu-phone.png" alt="13-plus-menu-phone, dark" width="390">

## 14-model-list-phone

The model list is a second page of the sheet, with a back arrow.

<img src="14-model-list-phone.png" alt="14-model-list-phone, dark" width="390">

## 15-question-box-phone

On a phone, the question box keeps the plus button, the ontology, the model and the send button on one row.

<img src="15-question-box-phone.png" alt="15-question-box-phone, dark" width="390">

## 16-providers-phone

On a phone, providers and models are cards.

<img src="16-providers-phone.png" alt="16-providers-phone, dark" width="390">

## Where the pictures and the plan differ

- The prototype keeps the address of the "AI provider" setting. The plan moves it to `/settings/ai-model`.
- The "Web search" row of the plus menu is in no picture.
- At 360 px, long ontology and model names shorten.
- Opening the menu on desktop leaves a thin dark strip at the right of the top bar. It comes from the scroll lock of the prototype and is not wanted.
- The plan lets a step choose a model, effort and temperature. Picture 03 shows only the model.
- The plan gives an OpenAI-compatible provider optional headers and a way to set structured output. Picture 04 shows neither.

## Source

`source/prototype.patch` is the throw-away prototype behind the pictures. It applies to `main` at commit `21fb11e1`, uses fixtures with no API, is never merged and is not a base for the implementation.

To retake the pictures, use a scratch worktree of that commit. The shot names are the picture names. The browser is headful Chromium under a virtual display, never headless.

```bash
npm ci
git apply <path to>/source/prototype.patch
npm -w apps/web run build
UX_SCREENS_OUT=$PWD/out UX_SCREENS_MODES=dark xvfb-run -a node scripts/ux-screens/web.mjs <shot names>
```
