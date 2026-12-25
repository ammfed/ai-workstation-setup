# OpenRouter key

The opt-in `openrouter` module keeps one [OpenRouter](https://openrouter.ai) key and one
decision model for the tools that can reach a model through OpenRouter by their own
documented settings. There is no default model: the installer asks which one to use.
[Jev](https://openrouter.ai/typesafe/jev-1.13), TypeSafe's fast structured decision model, is one
of the listed choices, and you can type any other versioned model id from openrouter.ai/models.

```sh
export OPENROUTER_API_KEY=...        # or leave it unset and paste it on the last screen
./install.sh --modules openrouter,voice-mode
```

The key is read from `OPENROUTER_API_KEY` or pasted hidden on the setup's last screen (at a
terminal, after the install), never from an answers file,
and stored only in `~/.config/ai-workstation-setup/openrouter/.env` (mode 600), outside this
clone. With no key given, the module creates that file empty for you to fill in.
`OPENROUTER_MODEL` sets the model. The list is `typesafe/jev-1.13`, `anthropic/claude-haiku-5.5`
and `google/gemini-3.8-flash`, or you type another id. Keep a versioned model id, not a moving
alias, so a tool's behavior changes only when you change it. With no answer (for example an
unattended run), the module does not pick one. It skips the model steps and lists the missing answer as a to-do. The key is still handled.

## Which tools use it

| Tool | Uses the key | How |
| --- | --- | --- |
| Voice mode actions | yes | `actions.chooser.keyFile` points at the key file, and `actions.chooser.model` is `OPENROUTER_MODEL` ([voice mode](voice-mode.md)). |
| [compact-adviser](https://github.com/kunchenguid/compact-adviser) | no | It calls TypeSafe directly and documents no OpenRouter setting. Give it `TYPESAFE_API_KEY` (from the TypeSafe console) instead. |

This setup does not wrap or patch any tool to send its requests elsewhere. It writes only the
settings a tool documents. If compact-adviser later documents an OpenRouter setting, it can be
wired here the same way as voice mode.
