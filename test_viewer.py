import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from viewer import snapshot, forest, PREFIX


class ViewerTest(unittest.TestCase):
    def test_cross_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / "environment-id").write_text("local")
            db = sqlite3.connect(home / "statev2.sqlite")
            db.executescript(f"""
                CREATE TABLE projection_projects(project_id,title,deleted_at);
                INSERT INTO projection_projects VALUES ('a','A',NULL),('b','B',NULL);
                CREATE TABLE {PREFIX}threads(thread_id,project_id,title,default_provider,payload_json,
                    updated_at,archived_at,deleted_at);
                CREATE TABLE {PREFIX}runs(run_id,thread_id,ordinal,status,payload_json);
                INSERT INTO {PREFIX}runs VALUES (1,'3',1,'running','{{}}'),(2,'3',2,'failed','{{}}');
                CREATE TABLE {PREFIX}runtime_requests(thread_id,kind,status,resolved_at);
                INSERT INTO {PREFIX}runtime_requests VALUES ('17','user_input','pending',NULL),
                    ('4','command_approval','pending',NULL),('5','user_input','resolved','now');
            """)
            for i in range(18):
                parent = str(i-1) if i>2 else None
                raw = json.dumps(dict(lineage=dict(parentThreadId=parent, relationshipToParent='subagent')))
                db.execute(f"INSERT INTO {PREFIX}threads VALUES (?,?,?,'codex',?,?,NULL,NULL)",
                           (str(i), 'a' if i<10 else 'b', str(i), raw, i))
            db.commit()
            db.close()
            data = snapshot(home)
            rows = {n['id']:n for n in data['nodes']}
            self.assertEqual(len(rows), 18)
            self.assertEqual(len(data['nodes']), 18)
            self.assertEqual(sum(not n['parent'] for n in rows.values()), 3)
            self.assertEqual(rows['2']['pending'], 2)
            self.assertEqual(rows['2']['errors'], 1)
            self.assertEqual(rows['17']['depth'], 16)
            self.assertEqual(rows['17']['pid'], 'b')
            self.assertEqual(rows['17']['alerts'], ['質問'])
            self.assertEqual(rows['4']['alerts'], ['承認'])
            self.assertEqual(rows['17']['url'], 't3code://threads/local/17')

    def test_broken_links(self):
        nodes = {i:dict(id=i,parent=p,children=[],alerts=[],status='idle')
                 for i,p in [('a','b'),('b','a'),('c','missing')]}
        self.assertEqual(len(forest(nodes)), 3)
        self.assertTrue(nodes['c']['detached'])
