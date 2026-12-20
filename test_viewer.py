import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from viewer import snapshot, forest, PREFIX, model_effort


class ViewerTest(unittest.TestCase):
    def test_effort(self):
        self.assertEqual(model_effort({"options": {"effort": "max"}}), "max")
        self.assertIsNone(model_effort({"options": [{"id": "serviceTier", "value": "default"}]}))

    def test_cross_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / "environment-id").write_text("local")
            db = sqlite3.connect(home / "statev2.sqlite")
            db.executescript(f"""
                CREATE TABLE {PREFIX}provider_threads(provider_thread_id,provider,driver);
                INSERT INTO {PREFIX}provider_threads VALUES ('a','claudeAgent','claudeAgent'),('b','antigravity','antigravity');
                CREATE TABLE {PREFIX}provider_turns(thread_id,status,completed_at,payload_json,provider_thread_id);
                INSERT INTO {PREFIX}provider_turns VALUES
                    ('2','completed','2026-12-20T12:00:00Z','{{"turnTokenUsage":{{"usageStatus":"complete","inputTokens":8,"outputTokens":2}}}}','a'),
                    ('2','completed',2,'{{}}','b'), ('2','running',NULL,'{{}}','a'),
                    ('hidden','completed',3,'{{}}',NULL);
                CREATE TABLE projection_projects(project_id,title,deleted_at,archived_at);
                INSERT INTO projection_projects VALUES ('a','A',NULL,NULL),('b','B',NULL,NULL),('c','C',NULL,'now');
                CREATE TABLE {PREFIX}threads(thread_id,project_id,title,default_provider,payload_json,
                    updated_at,archived_at,deleted_at);
                CREATE TABLE {PREFIX}runs(run_id,thread_id,ordinal,status,payload_json);
                INSERT INTO {PREFIX}runs VALUES (1,'3',1,'running','{{}}'),(2,'3',2,'failed','{{}}');
                CREATE TABLE {PREFIX}runtime_requests(thread_id,kind,status,resolved_at);
                INSERT INTO {PREFIX}runtime_requests VALUES ('17','user_input','pending',NULL),
                    ('4','command_approval','pending',NULL),('5','user_input','resolved','now');
            """)
            def selection(value):
                return dict(model="example", options=[dict(id="reasoningEffort", value=value)])

            db.execute(f"UPDATE {PREFIX}runs SET payload_json=? WHERE run_id=2",
                       (json.dumps(dict(modelSelection=selection("high"))),))
            for i in range(18):
                parent = str(i-1) if i>2 else None
                issues = [dict(key='7', displayKey='#7', scope='example/project')] if i == 2 else []
                raw = json.dumps(dict(modelSelection=selection("medium") if i in (2, 3) else {}, issues=issues, lineage=dict(parentThreadId=parent, relationshipToParent='subagent')))
                db.execute(f"INSERT INTO {PREFIX}threads VALUES (?,?,?,'codex',?,?,NULL,NULL)",
                           (str(i), 'a' if i<10 else 'b', str(i), raw, i))
            db.executemany(f"INSERT INTO {PREFIX}threads VALUES (?,?,?,'codex',?,1,?,NULL)", [
                ('hidden','a','Archived',json.dumps(dict(lineage=dict(parentThreadId='2'))),'now'),
                ('hidden-project','c','Archived project','{}',None),
            ])
            db.execute(f"INSERT INTO {PREFIX}runtime_requests VALUES ('hidden','user_input','pending',NULL)")
            db.commit()
            db.close()
            data = snapshot(home)
            rows = {n['id']:n for n in data['nodes']}
            daily = {r['provider']:r for r in data['daily']}
            self.assertEqual(daily['claudeAgent']['input'], 8)
            self.assertEqual(daily['claudeAgent']['output'], 2)
            self.assertEqual(daily['claudeAgent']['measured'], 1)
            self.assertEqual(daily['claudeAgent']['missing'], 0)
            self.assertEqual(daily['antigravity']['missing'], 1)
            self.assertTrue(daily['codex']['archived'])
            self.assertNotIn('c', data['projects'])
            self.assertNotIn('hidden', rows)
            self.assertNotIn('hidden-project', rows)
            self.assertEqual(len(rows), 18)
            self.assertEqual(len(data['nodes']), 18)
            self.assertEqual(sum(not n['parent'] for n in rows.values()), 3)
            self.assertEqual(rows['2']['effort'], 'medium')
            self.assertEqual(rows['3']['effort'], 'high')
            self.assertIsNone(rows['4']['effort'])
            self.assertEqual(rows['2']['usage'], dict(tokens=10, measured=1, missing=1))
            self.assertEqual(rows['2']['issues'][0]['key'], '#7')
            self.assertIsNone(rows['17']['usage'])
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
