# Idea: cheaper models (not planned, noted 2026-12-30)

The point is to save money.

## Free models through OpenCode

- OpenCode offers some models free for a limited time. The list changes often.
- Its docs (https://opencode.ai/docs/zen/): "Free-tier chat models require OpenCode; use paid models or Go from other clients." So Claude Code can't use them, and we don't pretend to be OpenCode.
- Using them means supporting OpenCode as a second agent in the runner (`opencode run`):
  - tool limits, including the refused `git push`, rebuilt and tested in OpenCode's permission rules;
  - resuming a conversation and reading usage (not checked how);
  - a fallback when a free model disappears.
- Data: several free models may use what is sent to improve the model (Crux-Alpha, Iceman, Flint), and Nemotron says not to send confidential data. DeepSeek V4.1 Flash Free was listed as keeping nothing. From a summary of the docs page: check before relying on it.

## Model list in the web UI

- The runner asks periodically which models are available (Go: `GET https://opencode.ai/inference/go/v1/models`) and reports them to Nooted, so the model can be switched in the console.
- Later, maybe switch by itself, but only between models on a whitelist that an admin has chosen. Within the list: by price, what is left of the allowance, and whether a model accepts images.

## First

Measure what a typical Bung request costs on Go with DeepSeek V4.1 Flash. Only build more if the allowance runs short.
