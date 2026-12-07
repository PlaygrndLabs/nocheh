import unittest
from unittest.mock import patch

from . import turn_steps


class TurnStepTests(unittest.TestCase):
    def setUp(self):
        patcher=patch.multiple(turn_steps,_EMIT=None,_LAST=None);patcher.start();self.addCleanup(patcher.stop)

    def test_each_tool_kind_goes_out_once_and_never_its_arguments(self):
        lines=[];turn_steps.bind(lines.append)
        for tool in ('mcp__nocheh__archive_search','mcp__nocheh__archive_read','mcp__nocheh__browser','mcp__nocheh__memory_search','some_other_tool'):
            self.assertIsNone(turn_steps.tool_call(tool_name=tool,args={'query':'private words'}),'the tool always runs')
        self.assertEqual(lines,[{'event':'step','step':kind} for kind in ('messages','web','memory','tools')])

    def test_every_kind_is_one_nocheh_names(self):
        self.assertLessEqual(set(turn_steps.KIND.values())|{'tools'},set(turn_steps.STEPS))
        self.assertEqual(turn_steps.kind(None),'tools')

    def test_unbound_it_is_inert_and_a_turn_binds_it_once(self):
        self.assertIsNone(turn_steps.tool_call(tool_name='mcp__nocheh__browser'))
        turn_steps.bind(lambda line:None)
        with self.assertRaisesRegex(ValueError,'invalid_turn_steps'):turn_steps.bind(lambda line:None)

    def test_a_failing_line_never_stops_the_tool(self):
        def broken(line):raise OSError('closed')
        turn_steps.bind(broken)
        self.assertIsNone(turn_steps.tool_call(tool_name='mcp__nocheh__notion'))


if __name__=='__main__':unittest.main()
