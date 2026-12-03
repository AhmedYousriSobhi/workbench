"""`benchctl --help` lists the top-level verbs in panels (issue 1018, `cli.PANELS`), each panel in the order its modules register
the verbs (issue 857): moving a verb to another module, or reordering the imports in `benchctl/commands/__init__.py`, must not
reorder what a user reads. A new top-level verb must pick a panel."""

import click
import typer.main

from benchctl import cli

PANELS = {
    "Start and stop": ["plan", "up", "apply", "start", "stop", "open", "down", "scale"],
    "Look": ["status", "exec", "ssh", "logs", "get", "describe", "wait", "measure"],
    "Break and fix": ["submit", "set", "clear", "load", "scenario"],
    "Lab": ["import", "diff"],
    "Agents": ["serve", "export"],
    "Setup": ["check", "doctor", "preflight", "diag", "compose", "completion", "add", "remove", "validate", "reload", "refresh", "setup", "run", "ssh-key"],
}
TOP = [verb for verbs in PANELS.values() for verb in verbs]
GROUPS = {
    "get": ["ticket-bot", "nodes", "services", "workbench", "profiles", "checks", "trace", "slurm-stats", "slurm-checksum", "capture", "kube-audit", "lab", "endpoints", "faults", "traffic", "alerts", "scenario-status", "scenarios"],
    "set": ["node", "netem", "ticket-bot", "slurmd", "slurmctld", "k8s-step", "check", "jira-activity"],
    "clear": ["faults", "netem"],
    # verbs several modules add to: the import order in commands/__init__.py is what keeps these lists
    "add": ["check", "invite", "candidate"],
    "remove": ["jobs", "teleport-state", "jira-real-state", "storage-state", "check", "lab"],
    "validate": ["checks", "lab"],
    "run": ["lab", "ticket-team", "ticket-watch"],
    "export": ["profile", "lab-report", "test-report"],
    "wait": ["ready", "node-state", "alert", "scenario"],
}


def _names(cmd):
    return cmd.list_commands(click.Context(cmd))


def test_top_level_verbs_keep_their_help_order():
    assert _names(typer.main.get_command(cli.app)) == TOP


def test_every_top_level_verb_has_a_panel_and_panels_are_drawn_in_order():
    root = typer.main.get_command(cli.app)
    panels = [getattr(root.commands[n], "rich_help_panel", None) for n in _names(root)]
    assert None not in panels
    assert list(dict.fromkeys(panels)) == list(PANELS)
    for panel, verbs in PANELS.items():
        assert [n for n in _names(root) if root.commands[n].rich_help_panel == panel] == verbs


def test_group_verbs_keep_their_help_order():
    root = typer.main.get_command(cli.app)
    for group, expected in GROUPS.items():
        assert _names(root.get_command(click.Context(root), group)) == expected, group
