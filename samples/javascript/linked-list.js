class ListNode {
  constructor(val) {
    this.val = val;
    this.next = null;
  }
}

function build(values) {
  let head = null;
  let tail = null;
  for (const v of values) {
    const node = new ListNode(v);
    if (!head) {
      head = tail = node;
    } else {
      tail.next = node;
      tail = node;
    }
  }
  return head;
}

function reverse(head) {
  let prev = null;
  let curr = head;
  while (curr) {
    const next = curr.next;
    curr.next = prev;
    prev = curr;
    curr = next;
  }
  return prev;
}

let list = build([1, 2, 3, 4]);
list = reverse(list);

const seen = [];
for (let n = list; n; n = n.next) seen.push(n.val);
console.log(seen.join(" -> "));
