"""Stand-in for gradio while GPT-SoVITS training scripts run headless (they only call gr.Warning)."""


def Warning(message=None, *args, **kwargs):  # noqa: N802 - mirrors gradio's API
    if message:
        print(f"[warning] {message}")


def Info(message=None, *args, **kwargs):  # noqa: N802
    if message:
        print(f"[info] {message}")
