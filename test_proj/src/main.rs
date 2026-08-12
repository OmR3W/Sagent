// AI Test Code - Fixed Version (All intentional errors resolved)

mod geometry;

use geometry::Point;

#[derive(Debug)]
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

#[derive(Debug)]
struct UnprintableData {
    value: i32,
}

fn calculate_total(prices: &[f64], tax: f64) -> f64 {
    let mut total = 0.0;
    for price in prices {
        total += price;
    }
    total * (1.0 + tax)
}

fn process_user(user: &User) {
    println!("Processing user: {}", user.name);
}

fn get_status_code(status: Status) -> i32 {
    match status {
        Status::Active => 1,
        Status::Inactive => 0,
        Status::Pending => 2,
        Status::Archived => 3,
    }
}

fn compute_discount(amount: f64) -> f64 {
    amount * 0.20
}

fn mutate_data(numbers: &mut Vec<i32>) {
    numbers.push(100);
    numbers.push(200);
}

fn process_transaction() {
    let account_balance = 100.0;
    let new_balance = account_balance + 50.0;
    println!("New balance: {}", new_balance);
}

fn main() {
    let item_prices = vec![19.99, 45.50, 12.00];
    let tax_rate_str = "0.18";

    let tax_rate: f64 = tax_rate_str.parse().expect("Geçersiz vergi oranı");
    let final_price = calculate_total(&item_prices, tax_rate);
    println!("Final Price: {}", final_price);

    let active_user = User {
        id: 402,
        name: String::from("John Doe"),
        score: 88.5,
    };

    process_user(&active_user);

    println!("User name: {}", active_user.name);

    let data_node = UnprintableData { value: 42 };
    println!("Node details: {:?}", data_node);

    let mut numbers = vec![1, 2, 3];
    mutate_data(&mut numbers);
    println!("Numbers: {:?}", numbers);

    let status_code = get_status_code(Status::Archived);
    println!("Status code: {}", status_code);

    let discount = compute_discount(200.0);
    println!("Discount: {}", discount);

    process_transaction();

    println!("User ID: {}, Score: {}", active_user.id, active_user.score);

    let point_a = Point::new(0.0, 0.0);
    let point_b = Point::new(3.0, 4.0);
    println!("Point A: {:?}", point_a);
    println!("Point B: {:?}", point_b);
    println!("Distance A-B: {}", point_a.distance(&point_b));
}
