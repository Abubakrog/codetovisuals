#include <iostream>
#include <vector>
using namespace std;

struct Node {
    int val;
    Node* left = nullptr;
    Node* right = nullptr;
    Node(int v) : val(v) {}
};

Node* insert(Node* node, int val) {
    if (!node) return new Node(val);
    if (val < node->val) {
        node->left = insert(node->left, val);
    } else {
        node->right = insert(node->right, val);
    }
    return node;
}

void inorder(Node* node, vector<int>& out) {
    if (!node) return;
    inorder(node->left, out);
    out.push_back(node->val);
    inorder(node->right, out);
}

int main() {
    vector<int> values = {8, 3, 10, 1, 6, 14};
    Node* root = nullptr;
    for (int v : values) {
        root = insert(root, v);
    }
    vector<int> result;
    inorder(root, result);
    for (int x : result) cout << x << " ";
    cout << endl;
    return 0;
}
