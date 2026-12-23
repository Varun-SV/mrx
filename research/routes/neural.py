"""Two independent local decoders. Only a slab of hidden states crosses the boundary."""

from dataclasses import dataclass
from itertools import product

import torch
from torch import Tensor

from research.latent.bridge import Decoder, Projection, State

STATIONS = "ABCDEF"
FORMS = (
    "Station {0} sends parcels to station {1}.",
    "Station {1} receives parcels from station {0}.",
    "Packages leave {0} and arrive at {1}.",
    "From {0} the next stop is {1}.",
    "The next station after {0} is {1}.",
    "Parcels sent from {0} arrive at {1}.",
    "A shipment goes from {0} to {1}.",
    "To reach {1} start at {0}.",
)
LAYER = 9


def training_examples():
    # Never show a whole route, any question, or the edges A->B ... F->A.
    for template, (i, x), (j, y) in product(
        FORMS, enumerate(STATIONS), enumerate(STATIONS)
    ):
        if i != j and j != (i + 1) % len(STATIONS):
            yield template.format(x, y), i, j


@dataclass(frozen=True)
class Packet:
    # Fixed size for a given model, no text, question, graph indices or token IDs.
    data: bytes


class Source:
    def __init__(self, decoder: Decoder, layer=LAYER):
        self.decoder = decoder
        self.layer = layer

    def read(self, facts: list[str]) -> Tensor:
        return self.decoder.read(facts, (self.layer,))[self.layer]

    def capture(self, facts: list[str]) -> Packet:
        if len(facts) != len(STATIONS) or any(
            not isinstance(s, str) or not 1 <= len(s) <= 128 or not s.endswith(".")
            for s in facts
        ):
            raise ValueError("Provide six short route statements ending in periods.")
        # Each tap is on the same punctuation, after GPT-2 has seen the entire fact.
        h = self.read(facts).to(dtype=torch.bfloat16, device="cpu").contiguous()
        return Packet(h.view(torch.uint8).numpy().tobytes())


def unpack(packets: list[Packet], width: int) -> Tensor:
    if not packets or any(len(p.data) != len(STATIONS) * width * 2 for p in packets):
        raise ValueError("Packet shape does not match this model.")
    buf = bytearray(b"".join(p.data for p in packets))
    return torch.frombuffer(buf, dtype=torch.bfloat16).view(
        len(packets), len(STATIONS), width
    )


def profile(hidden: Tensor) -> list[list[float]]:
    """64 actual channel RMS readings per row. Display only, never used by inference."""
    return (
        hidden.float()
        .reshape(-1, 64, hidden.size(-1) // 64)
        .square()
        .mean(-1)
        .sqrt()
        .cpu()
        .tolist()
    )


class Receiver:
    def __init__(self, decoder: Decoder, projection: Projection, alphabet=STATIONS):
        self.b = decoder
        self.projection = projection
        self.width = projection.center.numel()
        self.alphabet = alphabet
        self.head = decoder.embeddings("Routes:")
        self.row = decoder.embeddings("\nFrom")
        self.arrow = decoder.embeddings(" ->")
        self.query = decoder.embeddings("\n\nPath:\nFrom")

    def open(self, packets: list[Packet]) -> Tensor:
        hidden = unpack(packets, self.width).to(self.b.device)
        batch, rows, _ = hidden.shape
        # Reuse phase one's dual ridge solver. Its two outputs now correspond to
        # the two ends of a route. Neither is decoded or rounded to a station.
        values = self.projection(hidden.flatten(0, 1))
        keys = values.carry.view(batch, rows, -1)
        destinations = values.message.view(batch, rows, -1)
        parts = [self.head.expand(batch, -1, -1)]
        for i in range(rows):
            parts.extend(
                (
                    self.row.expand(batch, -1, -1),
                    keys[:, i : i + 1].to(self.b.dtype),
                    self.arrow.expand(batch, -1, -1),
                    destinations[:, i : i + 1].to(self.b.dtype),
                )
            )
        return torch.cat(parts, 1)

    def _validate_route(self, memory, starts, hops):
        if (
            len(starts) != memory.size(0)
            or type(hops) is not int
            or not 1 <= hops <= 5
            or any(
                not isinstance(s, str) or len(s) != 1 or s not in self.alphabet
                for s in starts
            )
        ):
            raise ValueError("Choose a station and one to five hops.")

    def follow(self, memory: Tensor, starts: list[str], hops: int, telemetry=False):
        """B predicts each next stop. The loop only controls the number of queries."""
        self._validate_route(memory, starts, hops)
        n = len(starts)
        prefix = torch.cat((memory, self.query.expand(n, -1, -1)), dim=1)
        current = self.b.tokens([" " + s for s in starts]).input_ids
        valid = [True] * n
        for _ in range(hops):
            inputs = torch.cat(
                (prefix, self.b.embed(current), self.arrow.expand(n, -1, -1)), 1
            )
            result = self.b.model(
                inputs_embeds=inputs,
                use_cache=False,
                logits_to_keep=1,
                output_hidden_states=telemetry,
            )
            # The entire B vocabulary competes. No graph search or forced answer.
            current = result.logits[:, -1].argmax(-1, keepdim=True)
            names = [s.strip() for s in self.b.tokenizer.batch_decode(current)]
            valid = [
                ok and len(s) == 1 and s in self.alphabet for ok, s in zip(valid, names)
            ]
            yield (
                [s if ok else "" for s, ok in zip(names, valid)],
                (profile(result.hidden_states[-1][:, -1]) if telemetry else None),
            )

    def generate_path(self, memory: Tensor, starts: list[str], hops: int):
        """One completion. Only the starting station and initial arrow are supplied."""
        self._validate_route(memory, starts, hops)
        length = (
            "one station",
            "two stations",
            "three stations",
            "four stations",
            "five stations",
        )[hops - 1]
        prompts = [
            f" \n\nQuestion: Starting at {s}, what is the path of the next {length}?\nAnswer: {s} ->"
            for s in starts
        ]
        # Stop after the expected length, with no forced separators or injected hops.
        yield from self._complete(memory, prompts, 2 * hops - 1)

    def ask(self, memory: Tensor, questions: list[str], limit=32):
        """Literal question sent to B only. Greedy first line, no path loop."""
        if len(questions) != len(memory) or any(
            not isinstance(q, str)
            or not q.strip()
            or len(q) > 200
            or not q.isprintable()
            for q in questions
        ):
            raise ValueError("Enter one question of up to 200 characters.")
        yield from self._complete(
            memory, ["\n\nQuestion: " + q + "\nAnswer:" for q in questions], limit
        )

    def _complete(self, memory: Tensor, prompts: list[str], limit: int):
        batch = self.b.tokens(prompts)
        if not batch.attention_mask.all():
            raise ValueError("Batch only questions of equal token length.")
        inputs = torch.cat((memory, self.b.embed(batch.input_ids)), 1)
        cache = None
        finished = [False] * len(prompts)
        for _ in range(limit):
            out = self.b.model(
                inputs_embeds=inputs,
                use_cache=True,
                past_key_values=cache,
                logits_to_keep=1,
            )
            cache = out.past_key_values
            ids = out.logits[:, -1].argmax(-1, keepdim=True)
            chunks = self.b.tokenizer.batch_decode(ids, skip_special_tokens=True)
            yield [
                "" if done else s.partition("\n")[0]
                for done, s in zip(finished, chunks)
            ]
            finished = [done or "\n" in s or not s for done, s in zip(finished, chunks)]
            if all(finished):
                return
            inputs = self.b.embed(ids)


def calibrate(source: Source, reader: Decoder) -> Receiver:
    sentences, origins, targets = zip(*training_examples())
    hidden = torch.cat(
        [source.read(list(sentences[i : i + 48])) for i in range(0, len(sentences), 48)]
    )
    token_ids = reader.tokens([" " + s for s in STATIONS]).input_ids
    if token_ids.shape != (len(STATIONS), 1) or token_ids.unique().numel() != len(
        STATIONS
    ):
        raise ValueError("B needs six distinct single-token station names.")
    vectors = reader.embed(token_ids[:, 0])
    mapping = Projection.fit(
        hidden, State(vectors[list(origins)], vectors[list(targets)]), ridge=0.005
    )
    return Receiver(reader, mapping)


def load_pair(device: str, download=False):
    from research.latent.__main__ import DEFAULT_A

    if device.startswith("cuda") and not torch.cuda.is_available():
        raise RuntimeError("The default 4-bit Llama reader needs a CUDA GPU.")
    source = Source(Decoder.load("gpt2", device, download))
    reader = Decoder.load(DEFAULT_A, device, download)
    with torch.inference_mode():
        return source, calibrate(source, reader)
