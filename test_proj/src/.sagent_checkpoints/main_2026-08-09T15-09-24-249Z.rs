// AI Test Code with Multiple Intentional Rust Errors

enum Status {
    Active,
    Inactive,
    Pending,
    Archived,
}

struct User {
    id: u64,
    name: String,
    score: f64,
}

struct UnprintableData {
    value: i32,
}

fn calculate_total(prices: &[f64], tax: f64) -> f64 {
    let mut total = 0.0;
    for price in prices {
        // ERROR 1 [Syntax Error]: Missing semicolon at the end of the line
        total += price
    }
    total * (1.0 + tax)
}

fn process_user(user: User) {
    println!("Processing user: {}", user.name);
}

fn get_status_code(status: Status) -> i32 {
    // ERROR 2 [Non-Exhaustive Match]: `Status::Archived` variant is missing in match expression
    match status {
        Status::Active => 1,
        Status::Inactive => 0,
        Status::Pending => 2,
    }
}

fn compute_discount(amount: f64) -> f64 {
    // ERROR 3 [Mismatched Return Type]: Declared return type is f64, but returning a string literal
    "20% discount"
}

fn mutate_data(numbers: &mut Vec<i32>) {
    // ERROR 4 [Borrow Checker]: Multiple active mutable borrows in the same scope
    let first_ref = &mut numbers;
    let second_ref = &mut numbers;
    first_ref.push(100);
    second_ref.push(200);
}

fn process_transaction() {
    // ERROR 5 [Undeclared Identifier]: `account_balance` is not defined in this scope
    let new_balance = account_balance + 50.0;
    println!("New balance: {}", new_balance);
}

fn main() {
    let item_prices = vec![19.99, 45.50, 12.00];
    let tax_rate_str = "0.18";

    // ERROR 6 [Type Mismatch]: Passing &str ("0.18") to calculate_total where f64 is expected
    let final_price = calculate_total(&item_prices, tax_rate_str);
    println!("Final Price: {}", final_price);

    let active_user = User {
        id: 402,
        name: String::from("John Doe"),
        score: 88.5,
    };

    // `active_user` is moved here into `process_user`
    process_user(active_user);

    // ERROR 7 [Ownership / Use After Move]: `active_user` was moved into `process_user`, cannot be used again
    println!("User name: {}", active_user.name);

    let data_node = UnprintableData { value: 42 };
    // ERROR 8 [Trait Bound Not Satisfied]: `UnprintableData` does not implement `std::fmt::Debug`
    println!("Node details: {:?}", data_node);
}
