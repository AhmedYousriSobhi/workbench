"""bmc.dialect in sim.yaml (issue 997): which thermal and power resources each node's BMC serves, decided once in the inventory."""
import copy
from pathlib import Path

import pytest
import yaml

from benchctl import compose, hwinventory

SIM = yaml.safe_load((Path(__file__).resolve().parent.parent / "sim.yaml").read_text())


def with_dialect(value):
    sim = copy.deepcopy(SIM)
    sim["bmc"] = {**(sim.get("bmc") or {}), "dialect": value}
    return sim


def kinds(inventory):
    return {n["kind"]: n["bmc_dialect"] for n in inventory["nodes"]}


def test_default_is_legacy_for_every_node():
    assert set(kinds(hwinventory.build(SIM)).values()) == {"legacy"}
    assert hwinventory.dialect_problems(SIM) == []


def test_one_name_applies_to_every_node():
    assert set(kinds(hwinventory.build(with_dialect("modern"))).values()) == {"modern"}


def test_a_mapping_mixes_vendors_and_a_kind_left_out_is_legacy():
    got = kinds(hwinventory.build(with_dialect({"gpu": "modern"})))
    assert got["gpu"] == "modern" and got["compute"] == "legacy"
    assert hwinventory.dialect_of(with_dialect({"gpu": "both"}), "k8s-gpu") == "legacy"


@pytest.mark.parametrize("value,message", [
    ("redfish2", "bmc.dialect must be one of legacy, modern, both (or a mapping by node kind), not 'redfish2'"),
    ({"gpus": "modern"}, "bmc.dialect: 'gpus' is not a node kind; use compute, gpu, k8s-cpu, k8s-gpu, real-gpu"),
    ({"gpu": "new"}, "bmc.dialect.gpu must be one of legacy, modern, both, not 'new'"),
])
def test_a_wrong_value_gets_one_message_and_compose_writes_nothing(value, message):
    sim = with_dialect(value)
    assert hwinventory.dialect_problems(sim) == [message]
    with pytest.raises(hwinventory.BmcDialectError, match="bmc.dialect"):
        compose.generate(sim, {"groups": ["core", "mocks"]})


def test_every_dialect_kind_is_a_real_node_kind():
    from benchctl import nodes

    every = {k for _, k in nodes.node_names(SIM)} | {"k8s-cpu", "k8s-gpu"}
    assert set(hwinventory.DIALECT_KINDS) >= every - {"login"}
