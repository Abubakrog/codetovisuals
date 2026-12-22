class Node {
  constructor(val) {
    this.val = val;
    this.left = null;
    this.right = null;
  }
}

function insert(node, val) {
  if (node === null) return new Node(val);
  if (val < node.val) {
    node.left = insert(node.left, val);
  } else {
    node.right = insert(node.right, val);
  }
  return node;
}

function inorder(node, out) {
  if (!node) return;
  inorder(node.left, out);
  out.push(node.val);
  inorder(node.right, out);
}

let root = null;
for (const v of [8, 3, 10, 1, 6, 14]) {
  root = insert(root, v);
}

const result = [];
inorder(root, result);
console.log("In order:", result.join(", "));
