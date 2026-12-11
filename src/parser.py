"""YAML parsing."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

from .model import Config, Family, Person, Relationship

UNNAMED = ("identifier", "unknown", "blank")


def load_family_file(path: Path, config_name: str | None = None) -> Family:
    """Load a family YAML file into typed model objects.

    `config_name` picks one of the file's named `configs`; by default the
    file's `config` is used.
    """
    with path.open("r", encoding="utf-8") as file:
        raw = yaml.safe_load(file) or {}

    people = _parse_people(raw.get("people", {}))
    relationships = tuple(_parse_relationships(raw.get("relationships", [])))
    config = _parse_config(_select_config(raw, config_name), people)
    return Family(people=people, relationships=relationships, config=config)


def _select_config(raw: dict[str, Any], config_name: str | None) -> dict[str, Any]:
    """The raw config to use: a named one, or the default `config`.

    The default may be a mapping of its own or the name of one of `configs`
    (a YAML alias such as `config: *web` already loads as that mapping).
    """
    configs = raw.get("configs") or {}
    if not isinstance(configs, dict):
        raise ValueError("configs must be a mapping of names to configs")
    if config_name is None:
        config_name = raw.get("config") if isinstance(raw.get("config"), str) else None
        if config_name is None:
            return raw.get("config") or {}
    if config_name not in configs:
        available = ", ".join(map(str, configs)) or "none"
        raise ValueError(f"unknown config {config_name!r} (configs: {available})")
    return configs[config_name] or {}


def _parse_people(raw_people: dict[str, Any]) -> dict[str, Person]:
    people: dict[str, Person] = {}
    for identifier, raw_person in raw_people.items():
        raw_person = raw_person or {}
        people[identifier] = Person(
            identifier=identifier,
            name=raw_person.get("name"),
            secondary_name=raw_person.get("secondaryName"),
        )
    return people


def _parse_relationships(raw_relationships: list[dict[str, Any]]) -> list[Relationship]:
    relationships: list[Relationship] = []
    for index, raw_relationship in enumerate(raw_relationships):
        raw_relationship = raw_relationship or {}
        relationships.append(
            Relationship(
                index=index,
                partners=tuple(raw_relationship.get("partners") or ()),
                children=tuple(raw_relationship.get("children") or ()),
                current=raw_relationship.get("current", True) is not False,
            )
        )
    return relationships


def _parse_config(raw_config: dict[str, Any], people: dict[str, Person]) -> Config:
    """Parse optional config, defaulting origin to the first person.

    Only origin, skipExpansion, skipVisit and unnamed apply to the PNG. The view
    fields the web viewer also reads (view, degrees, partnerSteps,
    siblingSteps) are ignored: the PNG always shows everyone reachable.
    """
    origin = raw_config.get("origin")
    if not origin:
        origin = next(iter(people), None)
    if origin is None:
        raise ValueError(
            "family YAML must define at least one person or a config.origin"
        )
    if origin not in people:
        raise ValueError(f"config.origin references unknown person {origin!r}")

    skip_visit = frozenset(raw_config.get("skipVisit") or ())
    if origin in skip_visit:
        raise ValueError("config.origin cannot also be listed in config.skipVisit")

    unnamed = raw_config.get("unnamed") or "blank"
    if unnamed not in UNNAMED:
        raise ValueError(
            f"config.unnamed should be {', '.join(UNNAMED)}, not {unnamed!r}"
        )

    return Config(
        origin=origin,
        skip_expansion=frozenset(raw_config.get("skipExpansion") or ()),
        skip_visit=skip_visit,
        unnamed=unnamed,
    )
