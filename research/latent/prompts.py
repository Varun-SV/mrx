"""Fixed prompts, calibration examples and input contract for the digit experiment."""

import re

EXAMPLES = {"6+1": 7, "9-7": 2, "4+1": 5, "7-4": 3}
PREFIX = "".join(f"{expr}={answer}\n" for expr, answer in EXAMPLES.items())
QA_PREFIX = (
    "Q: How much is 6 plus 1?\nA: 7\n"
    "Q: How many ears does a human have?\nA: 2\n"
    "Q: How many legs does a cat have?\nA: 4\n"
)
FORMATS = {"json": '{{"answer": {}}}', "xml": "<answer>{}</answer>"}
EXPRESSION = re.compile(r"[0-9](?:[+-][0-9]){1,32}")
CONTINUATION = re.compile(r"[+-][0-9]")


def question(text: str) -> str:
    return f"{QA_PREFIX}Q: {text}\nA: "


def calibration() -> list[tuple[str, int]]:
    # Only calibration and benchmark construction ever compute numeric answers.
    pairs = []
    for sign in "+-":
        for right in range(3):
            for left in range(10):
                digit = left + right if sign == "+" else left - right
                if 0 <= digit <= 9:
                    expr = f"{left}{sign}{right}"
                    pairs.append((f"{PREFIX}{expr}=", digit))
                    pairs.append((question(f"What is {expr}?"), digit))
    return pairs


def writer_prefix(style: str) -> str:
    # All samples are constant across questions. B is responsible for the entire next line.
    return (
        "".join(f"Value: {d} => {FORMATS[style].format(d)}\n" for d in "4837051926")
        + "Value:"
    )


def steps(text: str, *, continuing: bool = False) -> list[str]:
    """Split syntax only. Never solve a request or supply an intermediate answer."""
    text = text.strip()
    if not text or len(text) > 500 or "\n" in text or "\r" in text:
        raise ValueError("Enter one nonempty line of up to 500 characters.")
    if any(c.isalpha() for c in text):
        return [question(text)]
    expr = text.replace(" ", "")
    if continuing and CONTINUATION.fullmatch(expr):
        return [expr]
    if not EXPRESSION.fullmatch(expr):
        raise ValueError("Use a digit question or 1 to 32 operations such as 2+5-3.")
    return [expr[:3]] + [expr[i : i + 2] for i in range(3, len(expr), 2)]
