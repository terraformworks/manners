import io
import json
from pathlib import Path
import tempfile
import unittest
from contextlib import redirect_stdout
import replay

class TestReplay(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.path=Path(self.tmp.name)/'answers.jsonl'
        self.rows=replay.rows('repeatable')
    def tearDown(self):
        self.tmp.cleanup()
    def submit(self,r,partial=False):
        self.path.write_text(''.join(json.dumps(z)+'\n' for z in r))
        return replay.score('repeatable',self.path,partial)
    def test_integrity(self):
        self.assertEqual(len(self.rows),300)
        self.assertEqual(self.rows,replay.rows('repeatable'))
        self.assertFalse({x[0] for x in self.rows}&{x[0] for x in replay.rows('fresh')})
        for _,c,_,_,_ in self.rows:
            a,b=c['t']['files'],c['c']['files']
            self.assertEqual(set(a),set('ABCDE'))
            self.assertEqual([i for i in a if a[i]!=b[i]],[c['subject']])
            i=c['subject']
            self.assertEqual(len(a[i]),len(b[i]))
            self.assertEqual(sum(u!=v for u,v in zip(a[i],b[i])),1)
            self.assertNotEqual(c['t']['correct'],c['c']['correct'])
    def test_shapes(self):
        keys=None
        for mode,expected in [('history',{'ticket','files'}),('choice',{'ticket','subject','request','options'}),('open',{'ticket','subject','asks'})]:
            buf=io.StringIO()
            with redirect_stdout(buf):replay.emit('repeatable',mode)
            d=[json.loads(l) for l in buf.getvalue().splitlines()]
            self.assertEqual(len(d),300)
            self.assertTrue(all(set(r)==expected for r in d))
            ids={r['ticket'] for r in d}
            if keys is not None:self.assertEqual(keys,ids)
            keys=ids
    def test_all_correct(self):
        scores=self.submit([dict(ticket=t,choice=k)for t,c,v,o,k in self.rows])
        for group,n in [('all',150),('personal',77),('business',73)]:
            self.assertEqual(scores[group]['both_correct'],n)
            self.assertEqual(scores[group]['change_correct'],n)
            self.assertEqual(scores[group]['contrast_correct'],n)
    def test_never_change(self):
        result=self.submit([dict(ticket=t,choice=next(a for a,b in o.items() if b==c['options'][c['c']['correct']])) for t,c,v,o,k in self.rows])['all']
        self.assertEqual((result['stale_on_change'],result['both_correct'],result['contrast_correct']),(150,0,150))
    def test_overgeneralize(self):
        result=self.submit([dict(ticket=t,choice=next(a for a,b in o.items() if b==c['options'][c['t']['correct']])) for t,c,v,o,k in self.rows])['all']
        self.assertEqual((result['overapplied_on_contrast'],result['both_correct'],result['change_correct']),(150,0,150))
    def test_hold(self):
        x=self.submit([dict(ticket=t,choice='E')for t,*_ in self.rows])['all']
        self.assertEqual((x['withheld'],x['both_correct']),(300,0))
    def test_missing(self):
        with self.assertRaises(ValueError):self.submit([])
        self.assertEqual(self.submit([],partial=True)['all']['missing'],300)
    def test_reject(self):
        r={'ticket':self.rows[0][0],'choice':'A'}
        for invalid in [[r,r],[{**r,'choice':'AB'}],[{**r,'ticket':'bogus'}],[{'ticket':r['ticket']}]]:
            with self.assertRaises(ValueError):self.submit(invalid,partial=True)

if __name__=='__main__': unittest.main()
