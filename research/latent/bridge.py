"""Frozen decoder A -> centered ridge map -> decoder B, with optional A feedback."""

from dataclasses import dataclass

import torch
from torch import Tensor

from .prompts import (
    CONTINUATION,
    EXPRESSION,
    FORMATS,
    PREFIX,
    calibration,
    steps,
    writer_prefix,
)


@dataclass
class State:
    carry: Tensor  # A input embedding for the next operation
    message: Tensor  # B input embedding for the current response


@dataclass
class Projection:
    """Dual ridge regression keeps the solve small even for wide decoders."""

    center: Tensor
    keys: Tensor
    values: Tensor
    bias: Tensor
    width_a: int

    @classmethod
    def fit(cls, hidden: Tensor, targets: State, ridge: float = 0.1):
        x = hidden.float()
        y = torch.cat((targets.carry, targets.message), dim=-1).float()
        if x.ndim != 2 or y.ndim != 2 or x.size(0) != y.size(0) or ridge <= 0:
            raise ValueError("Expected paired matrices and positive regularization.")
        center, bias = x.mean(0), y.mean(0)
        x = x - center
        kernel = x @ x.T
        scale = kernel.diagonal().mean()
        if not torch.isfinite(scale) or scale <= 0:
            raise ValueError(
                "The selected layer has no usable variation across prompts."
            )
        kernel.diagonal().add_(ridge * scale)
        values = torch.linalg.solve(kernel, y - bias)
        return cls(center, x.T, values, bias, targets.carry.size(-1))

    def __call__(self, hidden: Tensor) -> State:
        # No token or class selection. Both destinations get a continuous vector.
        y = (hidden.float() - self.center) @ self.keys @ self.values + self.bias
        return State(y[:, : self.width_a], y[:, self.width_a :])


class Decoder:
    def __init__(self, model, tokenizer):
        self.model = model.eval().requires_grad_(False)
        self.tokenizer = tokenizer
        tokenizer.padding_side = "right"
        if tokenizer.pad_token_id is None:
            tokenizer.pad_token = tokenizer.eos_token
        self.embed = model.get_input_embeddings()
        self.device = self.embed.weight.device
        self.dtype = self.embed.weight.dtype

    @classmethod
    def load(cls, name: str, device: str, download: bool):
        from transformers import AutoModelForCausalLM, AutoTokenizer

        options = dict(local_files_only=not download, trust_remote_code=False)
        tokenizer = AutoTokenizer.from_pretrained(
            name, clean_up_tokenization_spaces=False, **options
        )
        dtype = torch.float32
        if device.startswith("cuda"):
            dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        model = AutoModelForCausalLM.from_pretrained(
            name, device_map={"": device}, dtype=dtype, use_safetensors=True, **options
        )
        return cls(model, tokenizer)

    def tokens(self, texts: list[str]):
        return self.tokenizer(
            texts, return_tensors="pt", add_special_tokens=False, padding=True
        ).to(self.device)

    def embeddings(self, text: str) -> Tensor:
        return self.embed(self.tokens([text]).input_ids)

    def digits(self, leading_space: bool) -> Tensor:
        prefix = " " if leading_space else ""
        tokens = self.tokens([prefix + str(i) for i in range(10)])
        if tokens.input_ids.size(1) != 1 or tokens.input_ids.unique().numel() != 10:
            raise ValueError("This tokenizer needs a different digit adapter.")
        return self.embed(tokens.input_ids)[:, 0]

    def read(
        self, texts: list[str], layers: tuple[int, ...], carry: Tensor | None = None
    ):
        tokens = self.tokens(texts)
        inputs, mask = self.embed(tokens.input_ids), tokens.attention_mask
        if carry is not None:
            prefix = self.embeddings(PREFIX).expand(len(texts), -1, -1)
            inputs = torch.cat((prefix, carry[:, None].to(self.dtype), inputs), dim=1)
            mask = torch.cat((mask.new_ones((len(texts), prefix.size(1) + 1)), mask), 1)
        # Skip A's vocabulary head altogether. The last non-padding position is the tap.
        states = self.model.base_model(
            inputs_embeds=inputs,
            attention_mask=mask,
            output_hidden_states=True,
            use_cache=False,
        ).hidden_states
        rows = torch.arange(len(texts), device=self.device)
        last = mask.sum(1) - 1
        return {layer: states[layer][rows, last] for layer in layers}


class Writer:
    """Only the format and a batch of B-width vectors enter this decoder."""

    def __init__(self, decoder: Decoder):
        self.b = decoder
        self.prefixes = {}
        self.suffix = decoder.embeddings(" =>")

    def generate(self, message: Tensor, style: str, on_token=None) -> list[str]:
        if style not in self.prefixes:
            self.prefixes[style] = self.b.embeddings(writer_prefix(style))
        n = message.size(0)
        inputs = torch.cat(
            (
                self.prefixes[style].expand(n, -1, -1),
                message[:, None].to(self.b.dtype),
                self.suffix.expand(n, -1, -1),
            ),
            dim=1,
        )
        cache, lines = None, [""] * n
        for _ in range(12):
            result = self.b.model(
                inputs_embeds=inputs,
                past_key_values=cache,
                use_cache=True,
                logits_to_keep=1,
            )
            cache = result.past_key_values
            ids = result.logits[:, -1].argmax(-1, keepdim=True)
            for i, token in enumerate(ids.tolist()):
                if "\n" in lines[i]:
                    continue
                piece = self.b.tokenizer.decode(token)
                if token[0] == self.b.tokenizer.eos_token_id:
                    piece = "\n"
                lines[i] += piece
                if on_token is not None:
                    on_token(piece.partition("\n")[0])
            if all("\n" in line for line in lines):
                break
            inputs = self.b.embed(ids)
        return [line.partition("\n")[0].strip() for line in lines]


def tune_writer(b: Decoder) -> Tensor:
    """Fit ten external vectors for this executor using just digit-format pairs."""
    base = b.digits(True).float()
    anchors = base.clone().requires_grad_()
    optimizer = torch.optim.Adam([anchors], lr=0.02)
    examples = []
    for style, fmt in FORMATS.items():
        prefix = b.embeddings(writer_prefix(style)).expand(10, -1, -1)
        suffix = b.embeddings(" =>").expand(10, -1, -1)
        tokens = b.tokens([" " + fmt.format(d) + "\n" for d in range(10)])
        examples.append((prefix, suffix, tokens))
    for i in range(24):
        optimizer.zero_grad()
        # Also practice on vectors pulled toward the mean, like uncertain projections.
        vector = anchors * 0.7 + anchors.mean(0) * 0.3 if i % 2 else anchors
        losses = []
        for prefix, suffix, tokens in examples:
            ids = tokens.input_ids
            inputs = torch.cat(
                (prefix, vector[:, None].to(b.dtype), suffix, b.embed(ids[:, :-1])), 1
            )
            logits = b.model(
                inputs_embeds=inputs, logits_to_keep=ids.size(1), use_cache=False
            ).logits.float()
            gold = ids.masked_fill(tokens.attention_mask == 0, -100)
            losses.append(
                torch.nn.functional.cross_entropy(logits.transpose(1, 2), gold)
            )
        loss = sum(losses) + 0.3 * (anchors - base).square().mean()
        loss.backward()
        optimizer.step()
    if not torch.isfinite(anchors).all():
        raise ValueError("Writer calibration diverged.")
    return anchors.detach()


class Experiment:
    def __init__(
        self,
        a: Decoder,
        b: Decoder,
        layer: int,
        control: int | None = None,
        anchors: Tensor | None = None,
    ):
        self.a = a
        self.writer = Writer(b)
        self.layer = layer
        layers = (layer,) if control is None else (layer, control)
        depth = a.model.config.num_hidden_layers
        if any(not -depth <= index <= depth or index == 0 for index in layers):
            raise ValueError(
                f"Choose a transformer layer from 1 to {depth}, or -1 to -{depth}."
            )
        self.digits = State(
            a.digits(False), b.digits(True) if anchors is None else anchors
        )
        prompts, labels = zip(*calibration())
        targets = State(
            self.digits.carry[list(labels)], self.digits.message[list(labels)]
        )
        batches = [
            a.read(list(prompts[i : i + 24]), layers)
            for i in range(0, len(prompts), 24)
        ]
        self.maps = {
            index: Projection.fit(
                torch.cat([batch[index] for batch in batches]), targets
            )
            for index in layers
        }
        self.untuned = None
        if control is not None and anchors is not None:
            self.untuned = Projection.fit(
                torch.cat([batch[layer] for batch in batches]),
                State(targets.carry, b.digits(True)[list(labels)]),
            )

    def advance(self, part: str, previous: State | None = None) -> State:
        if CONTINUATION.fullmatch(part):
            if previous is None:
                raise ValueError("A continuation needs an earlier result.")
            prompt, carry = part + "=", previous.carry
        else:
            prompt = PREFIX + part + "=" if EXPRESSION.fullmatch(part) else part
            carry = None
        hidden = self.a.read([prompt], (self.layer,), carry)[self.layer]
        return self.maps[self.layer](hidden)

    def run(self, text: str, previous: State | None = None) -> State:
        for part in steps(text, continuing=previous is not None):
            previous = self.advance(part, previous)
        return previous
