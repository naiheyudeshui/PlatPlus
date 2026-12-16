"""Launch the learning example with its own workspace."""

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from workbench_app import read_json, serve


def initialize_example(workbench):
    seed = read_json(HERE / 'seed.json')
    chapter = workbench.host.call('study.mindmap', 'node.create', args=seed['chapter'],
                                  request_id='learning-example-chapter')['value']['node']['id']
    workbench.host.call('study.review', 'card.create', args={**seed['card'], 'parent_id': chapter},
                        request_id='learning-example-card')
    workbench.host.call('study.tasks', 'task.create', args={'values': seed['task']}, request_id='learning-example-task')


if __name__ == '__main__':
    serve('learning-workbench', initialize_example)
